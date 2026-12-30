import axios from "axios";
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

export default function EventParticipants({event, endpoint, embedded=false}) {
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
      {rows?.map(p=><Link className="ev-person" key={p.id} to={`/base/${eventKey}/${encodeURIComponent(p.id)}`} state={{fromRoster:true}}>
        <span className="ev-person-name">{p.name || "Імʼя не вказано"}{p.seats>1 && <small> ×{p.seats}</small>}</span>
        <span className="ev-sum">{money(p.amount)}</span>
        <Method method={p.method}/>
        <ChevronRight size={15} aria-hidden/>
      </Link>)}
      {total != null && <div className="ev-total"><span>разом</span><span>{money(total)}</span></div>}
    </div>}
  </section>;
}
