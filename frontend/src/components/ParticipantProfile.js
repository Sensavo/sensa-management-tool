import React from "react";
import {useLocation, useNavigate, useParams} from "react-router-dom";
import {BookingMethod, money, useParticipantData} from "./EventParticipants";

const dateLabel = raw => String(raw || "").slice(0,10).split("-").reverse().join(".");

export default function ParticipantProfile({endpoint, actor}) {
  const {eventId, recordId} = useParams();
  const navigate = useNavigate();
  const {state} = useLocation();
  const eventKey = encodeURIComponent(eventId);
  const [client, status] = useParticipantData(`${endpoint}/events/${eventKey}/participants/${encodeURIComponent(recordId)}`);
  return <main className="ev-roster ev-profile">
    <header><button type="button" onClick={()=>state?.fromRoster ? navigate(-1) : navigate(`/event/${eventKey}/view?participants=1`)}>‹ до події</button>база</header>
    {status}
    {client && <>
      <h1>{client.name || "Імʼя не вказано"}</h1>
      {client.phone && <a href={`tel:${String(client.phone).replace(/[^+0-9]/g,"")}`}>{client.phone}</a>}
      {client.email && <a href={`mailto:${client.email}`}>{client.email}</a>}
      {client.birthday && <p>день народження · {dateLabel(client.birthday)}</p>}
      <h2>записи та оплати</h2>
      {client.visits.map(v=><div className="ev-visit" key={v.id}>
        <div><small>{dateLabel(v.date)} · місць {v.seats}{v.attendance === 1 ? " · відвідано" : v.attendance === -1 ? " · пропуск" : ""}</small>
          {v.title || "Подія"}</div>
        <span className="ev-sum">{money(v.amount)}</span><BookingMethod booking={v} actor={actor}/>
      </div>)}
      {!client.history_available && <small>Повна історія недоступна.</small>}
    </>}
  </main>;
}
