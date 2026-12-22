import Link from "next/link";

const TABS = [
  ["/invoices", "Invoices and estimates"],
  ["/invoices/recurring", "Recurring"],
  ["/invoices/payments", "Payments"],
  ["/invoices/products", "Products"],
  ["/invoices/settings", "Settings"],
] as const;

export function BillingTabs({ current }: { current: (typeof TABS)[number][0] }) {
  return (
    <nav aria-label="Billing" className="segmented mb-5">
      {TABS.map(([href, label]) => <Link key={href} href={href} aria-current={href === current ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
