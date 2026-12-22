do $$
declare w uuid:='10000000-0000-0000-0000-000000000001';other uuid:='10000000-0000-0000-0000-000000000002';actor uuid:=gen_random_uuid();source uuid;s uuid;k uuid:=gen_random_uuid();first_local timestamp:=(now() at time zone 'Europe/London')+interval '2 days';result integer;
begin
 source:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'email','series-fixture',null,'Recurring subject','Recurring body',null,null,null);
 s:=create_marketing_campaign_series(w,k,source,actor,'weekly',first_local,3);
 if create_marketing_campaign_series(w,k,source,actor,'weekly',first_local,3)<>s then raise exception 'Series replay duplicated';end if;
 if (select count(*) from marketing_campaign_drafts where series_id=s and status='draft')<>3 or exists(select 1 from campaign_batches b join marketing_campaign_drafts d on d.id=b.dispatch_key where d.series_id=s) then raise exception 'Series not inert';end if;
 if exists(select 1 from marketing_campaign_drafts where series_id=s and due_at at time zone 'Europe/London'<>first_local+make_interval(days=>7*(series_position-1))) then raise exception 'UK recurrence incorrect';end if;
 if transition_campaign_series(other,s,actor,'approve') or transition_campaign_series(w,s,actor,'release') then raise exception 'Unauthorised series change';end if;
 if not transition_campaign_series(w,s,actor,'approve') then raise exception 'Series approval failed';end if;
 if exists(select 1 from campaign_batches b join marketing_campaign_drafts d on d.id=b.dispatch_key where d.series_id=s) then raise exception 'Approval queued campaigns';end if;
 if not transition_campaign_series(w,s,actor,'release') or not transition_campaign_series(w,s,actor,'release') then raise exception 'Series release failed';end if;
 if (select count(*) from campaign_batches b join marketing_campaign_drafts d on d.id=b.dispatch_key where d.series_id=s)<>3 then raise exception 'Series delivery distinctness failed';end if;
 result:=cancel_campaign_series_remaining(w,s,actor);
 if result<>3 or exists(select 1 from campaign_batches b join marketing_campaign_drafts d on d.id=b.dispatch_key where d.series_id=s and b.status<>'cancelled') then raise exception 'Series cancellation failed';end if;
 source:=save_marketing_campaign_draft(w,gen_random_uuid(),actor,'whatsapp','series-fixture',null,null,'Body','synthetic_template','en_GB',null);
 s:=create_marketing_campaign_series(w,gen_random_uuid(),source,actor,'monthly',first_local,2);
 if not transition_campaign_series(w,s,actor,'approve') or not transition_campaign_series(w,s,actor,'release') then raise exception 'WA series release failed';end if;
 if (select count(*) from whatsapp_campaign_batches b join marketing_campaign_drafts d on d.id=b.id where d.series_id=s)<>2 then raise exception 'WA series incomplete';end if;
 if has_function_privilege('authenticated','transition_campaign_series(uuid,uuid,uuid,text)','execute') then raise exception 'Unsafe RPC grant';end if;
end $$;
select 'RECURRING_CAMPAIGN_SERIES_PASS';
