import axios from "axios";
import {toast} from "sonner";
import {Link, useSearchParams, useLocation} from "react-router-dom";
import React, {useEffect, useState} from "react";
import {Banknote, ChevronDown, ChevronRight, CircleMinus} from "lucide-react";
import altegioLogo from "../assets/altegio.png";
import monoLogo from "../assets/monobank.png";
import "./EventParticipants.css";

const labels = {altegio:"Altegio", jar:"Банка mono", cash:"Готівка", none:"Немає оплати"};
const amount = new Intl.NumberFormat("uk-UA", {maximumFractionDigits:2});
export const money = value => value == null ? "—" : amount.format(value) + " ₴";

export function Method({method}) {
  if (!labels[method]) return <span aria-label="Спосіб невідомий" title="Спосіб невідомий">—</span>;
  return <span className={"ev-method ev-" + method} role="img" aria-label={labels[method]} title={labels[method]}>
    {method === "cash" && <Banknote size={16} aria-hidden/>}
    {method === "none" && <CircleMinus size={15} aria-hidden/>}
    {method === "altegio" && <img src={altegioLogo} alt="" width="22" height="22" />}
    {method === "jar" && <img src={monoLogo} alt="" width="22" height="22" />}
  </span>;
}

// A personal display preference only. Never post this to the ledger or Altegio.
export function BookingMethod({booking, actor}) {
  const key = `poriadok:jar:v1:${actor || "device"}:${booking.id}`;
  const [jar, setJar] = useState(() => {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  });
  if (booking.method !== "cash" || actor === null) return <Method method={booking.method}/>;
  const action = jar ? "позначити як готівку" : "позначити як банку mono";
  const toggle = () => {
    try {
      if (jar) localStorage.removeItem(key);
      else localStorage.setItem(key, "1");
      setJar(!jar);
      toast.message(jar ? "Готівка · лише в цьому браузері" : "Банка mono · лише в цьому браузері");
    } catch {
      toast.error("Браузер не зберіг позначку.");
    }
  };
  return <button type="button" className="ev-switch" onClick={toggle} aria-pressed={jar}
    aria-label={`${booking.name || "Учасник"} · ${action}`} title={action}>
    <Method method={jar ? "jar" : "cash"}/>
  </button>;
}

export function useParticipantData(url) {
  const [request, setRequest] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setRequest(null);
    if (!url) return;
    const controller = new AbortController();
    axios.get(url, {signal: controller.signal}).then(({data}) => {
      if (!controller.signal.aborted) setRequest({url, data});
    }).catch(error => {
      if (!controller.signal.aborted) setRequest({url, error: error.response?.data?.detail || "Не вдалося отримати дані Altegio."});
    });
    return () => controller.abort();
  }, [url, attempt]);
  const result = request?.url === url ? request : null;
  return [result?.data, result?.error
    ? <p role="alert">{result.error} <button type="button" className="underline" onClick={()=>setAttempt(n=>n+1)}>повторити</button></p>
    : !result && <p role="status">завантажую…</p>];
}

export function useRoster(eventId) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const id = params.get("participants");
  const open = id === String(eventId) || (id === "1" && location.pathname.endsWith("/view"));
  const toggle = () => {
    const next = new URLSearchParams(params);
    if (open) next.delete("participants");
    else next.set("participants", String(eventId));
    setParams(next, {replace:true, state:location.state});
  };
  return [open, toggle];
}

export default function EventParticipants({event, endpoint, actor, embedded=false}) {
  const [expanded,toggle] = useRoster(event.id);
  const open = embedded || expanded;
  const eventKey = encodeURIComponent(event.id);
  const [data, status] = useParticipantData(open ? `${endpoint}/events/${eventKey}/participants` : null);
  const rows = data?.participants;
  const total = rows?.length && rows.every(p=>Number.isFinite(p.amount))
    ? rows.reduce((sum,p)=>sum+Math.round(p.amount*100),0)/100 : null;
  return <section className="ev-roster">
    {!embedded && <button type="button" className="ev-toggle" aria-expanded={open} onClick={toggle}>
      <span>учасники</span>
      <span>{rows ? rows.reduce((n,p)=>n+p.seats,0) : event.altegio_booked_count ?? "—"}<span className="ev-limit"> / {event.spots ?? "—"}</span></span>
      <ChevronDown size={18} aria-hidden/>
    </button>}
    {open && <div className="ev-body">
      {status}
      {rows?.length === 0 && <p>Записів на подію немає.</p>}
      {rows?.map(p=><div className="ev-person" key={p.id}><Link className="ev-person-name" to={`/base/${eventKey}/${encodeURIComponent(p.id)}`} state={{fromRoster:true}}>
        {p.name || "Імʼя не вказано"}{p.seats>1 && <small> ×{p.seats}</small>}</Link>
        <span className="ev-sum">{money(p.amount)}</span>
        <BookingMethod booking={p} actor={actor}/>
        <ChevronRight size={15} aria-hidden/>
      </div>)}
      {total != null && <div className="ev-total"><span>разом</span><span>{money(total)}</span></div>}
    </div>}
  </section>;
}
