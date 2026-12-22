const GRAPH = "https://graph.microsoft.com";

type InboxMessage = {
  id: string;
  subject: string | null;
  bodyPreview: string;
  receivedDateTime: string;
  from?: { emailAddress?: { address?: string } };
};

function graphRequest(url: string | URL, token: string, signal: AbortSignal, prefer?: string) {
  return fetch(url, {
    headers: { Authorization: "Bearer " + token, ...(prefer ? { Prefer: prefer } : {}) },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
}

export async function* outlookInboxPages(token: string, since: string, until: string, signal: AbortSignal) {
  let pageUrl = new URL("/v1.0/me/mailFolders/inbox/messages", GRAPH);
  pageUrl.search = new URLSearchParams({
    $top: "50",
    $orderby: "receivedDateTime asc",
    $select: "id,subject,bodyPreview,receivedDateTime,from",
    $filter: "receivedDateTime ge " + since + " and receivedDateTime lt " + until,
  }).toString();
  const visited = new Set<string>();
  for (;;) {
    if (pageUrl.origin !== GRAPH || !pageUrl.pathname.startsWith("/v1.0/") || visited.has(pageUrl.href)) {
      throw new Error("Microsoft returned an invalid inbox continuation");
    }
    visited.add(pageUrl.href);
    const response = await graphRequest(pageUrl, token, signal);
    if (!response.ok) throw new Error("Microsoft inbox request failed (" + response.status + ")");
    const page = await response.json() as { value?: InboxMessage[]; "@odata.nextLink"?: string };
    if (!Array.isArray(page.value)) throw new Error("Microsoft inbox response is missing messages");
    yield page.value;
    const next = page["@odata.nextLink"];
    if (!next) return;
    pageUrl = new URL(next);
  }
}

export async function outlookTextBody(message: InboxMessage, token: string, signal: AbortSignal) {
  const url = GRAPH + "/v1.0/me/messages/" + encodeURIComponent(message.id) + "?$select=body,internetMessageHeaders";
  const response = await graphRequest(url, token, signal, 'outlook.body-content-type="text"');
  if (response.status === 404) return null; // Message was removed from the mailbox after listing.
  if (!response.ok) throw new Error("Microsoft message body request failed (" + response.status + ")");
  const {body,internetMessageHeaders}=await response.json() as {body?:{content?:string;contentType?:string};internetMessageHeaders?:{name:string;value:string}[]};
  const automatic=(internetMessageHeaders??[]).some(h=>h.name.toLowerCase()==="auto-submitted"&&h.value.trim().toLowerCase()!=="no");
  const text=body?.contentType?.toLowerCase()==="text"&&typeof body.content==="string"?body.content:message.bodyPreview??"";
  return {text,automatic};
}

