"use client";

import { useState } from "react";
import Dialog from "../Dialog";
import Icon from "../Icon";
import StatusBadge from "../StatusBadge";
import { Badge } from "../ui/StatusBadges";

/* Help: opened from "How it works" in the header.
   Every part of the CRM, grouped like the sidebar. Each topic says what the screen is for, the steps in order, and
   anything easy to get wrong, beside a small preview made from the CRM's own buttons and badges where that helps.
   The button under each topic opens that place. */

// Where each staff topic lives. "/?view=<id>" views open in place on the dashboard page.
export const STEP_HREF = {
  start: "/",
  dashboard: "/",
  "top-bar": "/",
  "add-lead": "/?view=Leads",
  "lead-status": "/?view=Leads",
  "lead-file": "/?view=Leads",
  "follow-up": "/?view=Follow%20Ups",
  book: "/?view=Appointments",
  calendar: "/?view=Appointments",
  reminders: "/?view=Appointments",
  changes: "/?view=Confirmed",
  sessions: "/sessions",
  clients: "/clients",
  "client-profile": "/clients",
  psychologists: "/psychologists",
  "leave-requests": "/psychologists",
  "follow-ups": "/follow-ups",
  leave: "/follow-ups",
  reports: "/?view=Reports",
  settings: "/services",
};

function Field({ label, value, wide = false }) {
  return (
    <div className={`hp-field ${wide ? "is-wide" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function Steps({ items }) {
  return (
    <ol className="hp-steps">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ol>
  );
}

function Tip({ children }) {
  return (
    <p className="hp-tip">
      <Icon name="info" />
      <span>{children}</span>
    </p>
  );
}

const TOPICS = [
  /* ----- Getting started ----- */
  {
    id: "start",
    group: "Getting started",
    icon: "check",
    title: "Your day, step by step",
    go: "Go to the dashboard",
    body: (
      <>
        <p>A normal day on the staff side, in order:</p>
        <Steps
          items={[
            <>Open the <strong>Dashboard</strong>. Check the red alert and the cards at the top.</>,
            <>Ring the leads in <strong>Lead follow-up calls</strong>, overdue ones first. Update each lead after the call.</>,
            <>Send today&apos;s WhatsApp reminders and make the reminder calls in <strong>Appointments</strong>.</>,
            <>As clients come in, mark them <strong>arrived</strong> on the Appointments calendar.</>,
            <>Book the follow-ups psychologists asked for, from <strong>Follow-ups</strong>.</>,
            <>Before you leave, make sure every past appointment has its attendance recorded.</>,
          ]}
        />
        <Tip>Anything late or overdue shows in red. If you see red, that is the next thing to do.</Tip>
      </>
    ),
  },
  {
    id: "dashboard",
    group: "Getting started",
    icon: "dashboard",
    title: "The dashboard",
    go: "Go to the dashboard",
    body: (
      <>
        <p>The dashboard shows what needs attention today. Every card and list opens the full page behind it.</p>
        <Steps
          items={[
            <><strong>Top:</strong> search, today&apos;s date, Add lead, and the appointments booked for the next 7 days.</>,
            <><strong>Five cards:</strong> leads to call today, reminders due, psychologists available today, sessions recommended but not booked, and how many appointments are confirmed.</>,
            <><strong>Red alert:</strong> any psychologist with fewer than 4 sessions booked today or tomorrow. Press <strong>Book a session</strong> to fill the gap.</>,
            <><strong>Middle:</strong> lead calls for today, each psychologist&apos;s free slots, and today&apos;s appointments in time order.</>,
            <><strong>Bottom:</strong> reminders due today, quick actions, recent activity and the newest leads.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card hp-todo">
        <span className="home-chip is-danger" aria-hidden="true">
          Fewer than 4 sessions booked <Icon name="chevronRight" />
        </span>
        <span className="home-chip" aria-hidden="true">
          7 leads to call today <Icon name="chevronRight" />
        </span>
        <span className="home-chip" aria-hidden="true">
          2 reminders due <Icon name="chevronRight" />
        </span>
      </div>
    ),
  },
  {
    id: "top-bar",
    group: "Getting started",
    icon: "bell",
    title: "Search, alerts and your account",
    go: "Go to the dashboard",
    body: (
      <>
        <Steps
          items={[
            <><strong>Search</strong> on the dashboard finds any lead, client or appointment by name, phone number or ID.</>,
            <>The <strong>bell</strong> shows new bookings and changes. A number on it means there is something new. Press <strong>Mark all as read</strong> when you have seen them.</>,
            <>The <strong>menu under your name</strong> (top right) has your profile settings, the theme, <strong>Change password</strong> and Log out. Forgot your password? Use <strong>Forgot password?</strong> on the sign-in page.</>,
            <>The <strong>☰ button</strong> opens and closes the sidebar on small screens.</>,
          ]}
        />
      </>
    ),
  },

  /* ----- Leads ----- */
  {
    id: "add-lead",
    group: "Leads",
    icon: "plus",
    title: "Adding a new lead",
    go: "Add a lead",
    body: (
      <>
        <p>When someone calls, messages or walks in:</p>
        <Steps
          items={[
            <>Press <strong>Add lead</strong> (on the dashboard or the Leads page).</>,
            <>Fill in the <strong>name</strong>, <strong>mobile number</strong> and <strong>lead source</strong>. These three are required.</>,
            <>Pick the <strong>service</strong> they asked about, set the <strong>next follow-up</strong> (Tomorrow, In 3 days or Next week), and add a short note.</>,
            <>Press <strong>Save lead</strong>, or <strong>Save &amp; add another</strong> if more are waiting.</>,
          ]}
        />
        <p>New leads start as <StatusBadge status="New Lead" />.</p>
        <Tip>If the phone number already belongs to a lead or client, the CRM tells you before saving, so nobody is added twice.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card">
        <div className="hp-card-title">Add Lead</div>
        <Field label="Full name *" value="Meera Nair" />
        <Field label="Mobile number *" value="+91 98470 12345" />
        <Field label="Lead source *" value="Instagram" />
        <div className="hp-card-foot">
          <span className="btn btn-sm btn-primary" aria-hidden="true">
            Save lead
          </span>
        </div>
      </div>
    ),
  },
  {
    id: "lead-status",
    group: "Leads",
    icon: "users",
    title: "Lead statuses",
    go: "Open Leads",
    body: (
      <>
        <p>The status shows where each lead is. The tabs on the Leads page split them by status.</p>
        <p className="hp-flow">
          <StatusBadge status="New Lead" /> <span>then</span> <StatusBadge status="Will Inform" /> <span>or</span>{" "}
          <StatusBadge status="Interested" /> <span>then</span> <StatusBadge status="Yet to Confirm" /> <span>then</span>{" "}
          <StatusBadge status="Confirmed" />
        </p>
        <Steps
          items={[
            <><strong>New Lead:</strong> just added, nobody has spoken to them yet.</>,
            <><strong>Will Inform:</strong> they will get back to us. Set a follow-up date to call again.</>,
            <><strong>Interested:</strong> they want to go ahead but haven&apos;t chosen a time.</>,
            <><strong>Yet to Confirm:</strong> almost there; waiting on a date or a psychologist.</>,
            <><strong>Previous Client:</strong> someone who came to the clinic before.</>,
            <><strong>Confirmed:</strong> pick their psychologist first. A client profile is made automatically. You can confirm straight from any open status.</>,
            <><strong>Not Interested</strong> or <strong>Lost Lead:</strong> not going ahead. A reason is required.</>,
          ]}
        />
        <Tip>Confirmed, Not Interested and Lost Lead are final. If a lost lead comes back, add them as a new lead.</Tip>
      </>
    ),
  },
  {
    id: "lead-file",
    group: "Leads",
    icon: "note",
    title: "Working on a lead",
    go: "Open Leads",
    body: (
      <>
        <p>Tap any lead in the list to open it on the right. Use the search, source filter, <strong>Mine</strong> and the date filter to find them.</p>
        <Steps
          items={[
            <><strong>Overview:</strong> status, assigned psychologist, next follow-up and contact details. Buttons at the top call, WhatsApp or email them.</>,
            <><strong>Activity:</strong> log each call: the type, who made it, when, and the outcome.</>,
            <><strong>Communication:</strong> record what was said and when to get back to them.</>,
            <><strong>Edit:</strong> change the lead&apos;s details, follow-up date or assigned staff.</>,
          ]}
        />
        <Tip>Always set the next follow-up before closing a lead, or nobody will be reminded to call.</Tip>
      </>
    ),
  },
  {
    id: "follow-up",
    group: "Leads",
    icon: "phone",
    title: "Calling leads back",
    go: "Open follow-up calls",
    body: (
      <>
        <p>
          <strong>Follow-up calls</strong> (under Leads) lists every lead that needs a call, overdue first.
        </p>
        <Steps
          items={[
            <>Call the lead at the top of the list.</>,
            <>Open the lead and update its status and next follow-up.</>,
            <>Or use the buttons on the row: <strong>Done</strong> when the call is made, or <strong>Tomorrow</strong> to move it.</>,
          ]}
        />
        <Tip>A missed call stays red until someone calls and updates the lead.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card hp-todo">
        <span className="home-chip is-danger" aria-hidden="true">
          1 overdue call <Icon name="chevronRight" />
        </span>
        <span className="home-chip" aria-hidden="true">
          3 calls due today <Icon name="chevronRight" />
        </span>
        <span className="home-chip" aria-hidden="true">
          2 leads waiting to confirm <Icon name="chevronRight" />
        </span>
      </div>
    ),
  },

  /* ----- Appointments ----- */
  {
    id: "book",
    group: "Appointments",
    icon: "calendar",
    title: "Booking a session",
    go: "Open Appointments",
    body: (
      <>
        <p>
          A lead must be <StatusBadge status="Confirmed" /> with a psychologist first. Then:
        </p>
        <Steps
          items={[
            <>Press <strong>Book appointment</strong> (on Appointments, a client profile, or the dashboard).</>,
            <>Choose the <strong>client</strong>, the <strong>psychologist</strong> and the <strong>service</strong>.</>,
            <>Pick a <strong>day</strong>. Days with free time are marked.</>,
            <>Pick a <strong>time</strong>, or use <strong>Custom time</strong> for any other start time.</>,
            <>Add a note if needed, and press <strong>Book appointment</strong>.</>,
          ]}
        />
        <p>White times are free. A dashed time is held for a follow-up waiting for the client to confirm, and grey is taken.</p>
        <Tip>New bookings start as Scheduled. They turn Confirmed once the client confirms.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card">
        <div className="hp-card-title">Wednesday 30 December</div>
        <div className="slot-grid">
          <span className="slot" aria-hidden="true">
            10:00 AM
          </span>
          <span className="slot active" aria-hidden="true">
            11:10 AM
          </span>
          <span className="slot slot-tentative" aria-hidden="true">
            12:20 PM <span className="slot-tag">Tentative</span>
          </span>
          <span className="slot slot-booked" aria-hidden="true">
            2:00 PM <span className="slot-tag">Booked</span>
          </span>
          <span className="slot" aria-hidden="true">
            3:10 PM
          </span>
        </div>
      </div>
    ),
  },
  {
    id: "calendar",
    group: "Appointments",
    icon: "calendar",
    title: "Calendar and arrivals",
    go: "Open Appointments",
    body: (
      <>
        <p>
          <strong>Appointments</strong> opens on the calendar. Pick a day on the left to see every session that day.
        </p>
        <Steps
          items={[
            <>Filter by psychologist with the menu above the calendar.</>,
            <>When the client walks in, press <strong>Arrived</strong>. The psychologist sees it straight away.</>,
            <>Use <strong>Update</strong> on a row to confirm, reschedule, complete or cancel it, and <strong>Open</strong> to see all its details.</>,
          ]}
        />
        <Tip>The tabs at the top switch between the Calendar, the Appointment list and Sessions.</Tip>
      </>
    ),
  },
  {
    id: "reminders",
    group: "Appointments",
    icon: "bell",
    title: "Reminders",
    go: "Open Appointments",
    body: (
      <>
        <p>
          <strong>Appointment reminders</strong> (below the calendar) lists what is due today.
        </p>
        <Steps
          items={[
            <><strong>Two days before:</strong> a WhatsApp reminder. Press <strong>WhatsApp</strong>, send the message, then mark it sent.</>,
            <><strong>The day before</strong> and <strong>one hour before:</strong> call the client.</>,
            <>Record what happened: <strong>No answer</strong> (call again later), <strong>Confirmed</strong>, or <strong>Reschedule</strong> if they can&apos;t make it.</>,
          ]}
        />
        <Tip>&quot;Due now&quot; in red means the reminder should already have gone out.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>WhatsApp reminder</span>
          <Badge tone="success">Sent</Badge>
        </div>
        <div>
          <span>Confirmation call</span>
          <Badge tone="neutral">Due now</Badge>
        </div>
        <div>
          <span>Client said</span>
          <Badge tone="success">Confirmed</Badge>
        </div>
      </div>
    ),
  },
  {
    id: "changes",
    group: "Appointments",
    icon: "calendar",
    title: "Reschedule, cancel or no-show",
    go: "Open the appointment list",
    body: (
      <>
        <p>
          The <strong>Appointment list</strong> shows every booking. Filter by date, status and psychologist, or search for a client.
        </p>
        <Steps
          items={[
            <><strong>Reschedule:</strong> Update, then pick the new day and time. The old time is kept in the history as Rescheduled.</>,
            <><strong>Cancel:</strong> Update, then Cancel, and add the reason.</>,
            <><strong>Completed or missed:</strong> after the time has passed, record whether the client came.</>,
          ]}
        />
        <Tip>A past appointment that is still Scheduled or Confirmed has no attendance recorded. Record it the same day.</Tip>
      </>
    ),
  },
  {
    id: "sessions",
    group: "Appointments",
    icon: "note",
    title: "Sessions",
    go: "Open Sessions",
    body: (
      <>
        <p>An appointment becomes a session once it takes place.</p>
        <Steps
          items={[
            <><strong>Daily sessions:</strong> each day&apos;s sessions, split into new and follow-up sessions. Use the arrows or Upcoming, Last 30 days and Last 90 days.</>,
            <><strong>Session history:</strong> every past session, with its status.</>,
            <>Press <strong>View details</strong> on a row to see the session.</>,
          ]}
        />
        <Tip>Clinical notes are private to the psychologist and clinic administrators.</Tip>
      </>
    ),
  },

  /* ----- Clients and psychologists ----- */
  {
    id: "clients",
    group: "Clients & psychologists",
    icon: "user",
    title: "Clients",
    go: "Open Clients",
    body: (
      <>
        <p>
          A lead becomes a client when it is set to Confirmed with a psychologist. <strong>Clients</strong> lists them all.
        </p>
        <Steps
          items={[
            <>Search by name, phone number or client ID.</>,
            <>Filter by <strong>All</strong>, <strong>Active</strong> or <strong>Inactive</strong>, and by psychologist.</>,
            <>Tap a client to open their profile.</>,
          ]}
        />
        <Tip>If an existing client enquires again, link the new enquiry to their profile instead of making a second client.</Tip>
      </>
    ),
  },
  {
    id: "client-profile",
    group: "Clients & psychologists",
    icon: "user",
    title: "A client's profile",
    go: "Open Clients",
    body: (
      <>
        <Steps
          items={[
            <><strong>Top:</strong> Original lead, Edit details, Mark inactive, and Book appointment.</>,
            <><strong>Personal and contact information</strong> and a <strong>care</strong> summary: sessions so far, last and next appointment.</>,
            <><strong>Change primary psychologist</strong> moves the client to another psychologist. Existing appointments keep theirs.</>,
            <><strong>Further down:</strong> upcoming appointments, the full appointment history (including cancelled and rescheduled ones), session history, follow-ups and every enquiry.</>,
          ]}
        />
        <Tip>A client with open appointments or held follow-up slots can&apos;t be marked inactive. Cancel them or record attendance first.</Tip>
      </>
    ),
  },
  {
    id: "psychologists",
    group: "Clients & psychologists",
    icon: "userCheck",
    title: "Psychologists",
    go: "Open Psychologists",
    body: (
      <>
        <p>
          <strong>Psychologists</strong> lists every profile with this week&apos;s availability, sessions this month and current clients.
        </p>
        <Steps
          items={[
            <><strong>Add psychologist</strong> creates a new profile. Type their <strong>Login email</strong> (for example their Gmail) to give them access.</>,
            <>They open the CRM and choose <strong>Continue with Google</strong> with that email. They are linked automatically and land on their own dashboard. To remove access, <strong>Edit</strong> the profile and clear the email.</>,
            <><strong>View</strong> opens their page: details, upcoming sessions, assigned clients, and leads and reports by week or month.</>,
            <><strong>Availability</strong> sets their weekly working hours and blocked dates (training, time away). Nobody can be booked in a blocked time.</>,
            <><strong>Deactivate</strong> stops new bookings with them. Their history is kept.</>,
          ]}
        />
        <Tip>Days under 4 sessions are flagged in their reports, so you can fill their diary.</Tip>
      </>
    ),
  },
  {
    id: "leave-requests",
    group: "Clients & psychologists",
    icon: "clock",
    title: "Leave requests",
    go: "Open Psychologists",
    body: (
      <>
        <p>Psychologists ask for leave from their own workspace. Requests wait at the top of the Psychologists page.</p>
        <Steps
          items={[
            <>Check the dates and the reason.</>,
            <>If they have sessions booked in that time, reschedule those first.</>,
            <>Press <strong>Approve</strong> or <strong>Decline</strong>. You can add a short note.</>,
          ]}
        />
        <Tip>Approving blocks only the requested time. Booked sessions are never cancelled automatically.</Tip>
      </>
    ),
  },

  /* ----- Follow-ups ----- */
  {
    id: "follow-ups",
    group: "Follow-ups",
    icon: "bell",
    title: "Follow-ups after a session",
    go: "Open Follow-ups",
    body: (
      <>
        <p>
          After each session the psychologist records whether the client needs another one. Staff then arrange it in{" "}
          <strong>Follow-ups &gt; Follow-up records</strong>.
        </p>
        <Steps
          items={[
            <><strong>Next session:</strong> book it, or hold a time and wait for the client to confirm. A held time shows as Tentative and nobody else can book it.</>,
            <><strong>Contact client:</strong> a call to make, for example after a missed session.</>,
            <>After each call, record what happened: message sent, call completed, client responded, no response, or client will inform.</>,
            <>Once the client confirms, the held time becomes a real appointment.</>,
          ]}
        />
        <Tip>Use the Today, Upcoming and Missed tabs. Missed means the follow-up date has passed and nothing was booked.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>Neha · Next session</span>
          <Badge tone="warning">Tentative</Badge>
        </div>
        <div>
          <span>Deepak · Contact client</span>
          <Badge tone="danger">Contact needed</Badge>
        </div>
        <div>
          <span>Asha · Next session</span>
          <Badge tone="success">Booked</Badge>
        </div>
      </div>
    ),
  },
  {
    id: "leave",
    group: "Follow-ups",
    icon: "clock",
    title: "Daily schedule and capacity",
    go: "Open Follow-ups",
    body: (
      <>
        <p>
          <strong>Daily schedule</strong> shows each psychologist&apos;s day as numbered slots: who is booked, what is free and who is away.
        </p>
        <Steps
          items={[
            <>The ring shows how much of the day is booked. The red alert names anyone with fewer than 4 sessions.</>,
            <>Switch between <strong>Cards</strong>, <strong>Grid</strong> (every slot) and <strong>Month</strong>.</>,
            <>Press a free slot to book it.</>,
            <>If someone is off, press <strong>Mark on leave</strong> on their card. Their free slots close for that day.</>,
            <>The <strong>daily client roster</strong> at the bottom lists everyone coming in that day.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>
            <b className="hp-slotno">S1</b> Anjali · 10 am
          </span>
          <Badge tone="success">Confirmed</Badge>
        </div>
        <div>
          <span>
            <b className="hp-slotno">S2</b> Karthik · 11:30 am
          </span>
          <Badge tone="warning">Will inform</Badge>
        </div>
        <div>
          <span className="muted">
            <b className="hp-slotno">S3</b> + Book 1 pm
          </span>
        </div>
      </div>
    ),
  },

  /* ----- Management ----- */
  {
    id: "reports",
    group: "Management",
    icon: "chart",
    title: "Reports",
    go: "Open Reports",
    body: (
      <>
        <p>Pick a time range at the top (30 days, 90 days, 6 months, 12 months), or <strong>Mine</strong> for your own leads.</p>
        <Steps
          items={[
            <><strong>Leads tab:</strong> where leads come from, how each psychologist converts them, how appointments end, and how follow-ups are going.</>,
            <>Further down: <strong>why leads were lost</strong> and <strong>leads per staff member</strong>.</>,
            <><strong>Follow-up sessions tab:</strong> every follow-up session by psychologist and status.</>,
          ]}
        />
      </>
    ),
  },
  {
    id: "settings",
    group: "Management",
    icon: "settings",
    title: "Settings: services",
    go: "Open Settings",
    body: (
      <>
        <p>
          <strong>Settings</strong> lists the services the clinic offers, with their length and status.
        </p>
        <Steps
          items={[
            <><strong>Edit</strong> a service to change its name or length, or turn it off.</>,
            <><strong>Add service</strong> creates a new one.</>,
          ]}
        />
        <Tip>Changes apply to new bookings only. Appointments already booked keep their length.</Tip>
      </>
    ),
  },
];

export function GuideContent({ onGo, topics = TOPICS }) {
  const [active, setActive] = useState(topics[0].id);
  const topic = topics.find((item) => item.id === active) || topics[0];
  return (
    <div className="hp">
      <nav className="hp-nav" aria-label="Help topics">
        {topics.map((item, index) => (
          <div key={item.id} className="hp-nav-item">
            {item.group && item.group !== (topics[index - 1] || {}).group ? <span className="hp-nav-group">{item.group}</span> : null}
            <button type="button" aria-current={item.id === active ? "true" : undefined} onClick={() => setActive(item.id)}>
              <Icon name={item.icon} />
              {item.title}
            </button>
          </div>
        ))}
      </nav>
      <article className="hp-topic" aria-live="polite">
        <h3>{topic.title}</h3>
        <div className="hp-body">{topic.body}</div>
        {topic.preview ? (
          <div className="hp-preview" aria-hidden="true">
            {topic.preview}
          </div>
        ) : null}
        {onGo ? (
          <button type="button" className="btn btn-primary btn-sm hp-go" onClick={() => onGo(topic.id)}>
            {topic.go}
          </button>
        ) : null}
      </article>
    </div>
  );
}

// Header button: opens help from any staff page. onStep(id) goes to the matching screen.
export function HelpButton({ onStep, topics = TOPICS, title = "How the CRM works", subtitle = "Every part of the CRM, in plain steps. Pick a topic on the left." }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm help-btn" onClick={() => setOpen(true)} title={title}>
        <Icon name="info" />
        <span className="help-label">How it works</span>
      </button>
      {open && (
        <Dialog
          titleId="crm-guide-title"
          title={title}
          subtitle={subtitle}
          size="lg"
          onClose={() => setOpen(false)}
        >
          <div className="modal-body hp-modal">
            <GuideContent
              topics={topics}
              onGo={
                onStep
                  ? (id) => {
                      setOpen(false);
                      onStep(id);
                    }
                  : null
              }
            />
          </div>
        </Dialog>
      )}
    </>
  );
}

/* ----- Psychologist guide ----- */

export const PSYCHOLOGIST_STEP_SECTION = {
  "ps-routine": "dashboard",
  "ps-day": "dashboard",
  "ps-session": "dashboard",
  "ps-notes": "dashboard",
  "ps-follow-up": "recommendations",
  "ps-followups-page": "recommendations",
  "ps-clients": "clients",
  "ps-cases": "clients",
  "ps-calendar": "calendar",
  "ps-hours": "availability",
  "ps-leave": "availability",
  "ps-incentive": "profile",
  "ps-account": "profile",
};

export const PSYCHOLOGIST_TOPICS = [
  /* ----- Getting started ----- */
  {
    id: "ps-routine",
    group: "Getting started",
    icon: "check",
    title: "Your day, step by step",
    go: "Open My day",
    body: (
      <>
        <p>The clinic team books your appointments. You look after the sessions:</p>
        <Steps
          items={[
            <>Open <strong>My day</strong> and check who is coming.</>,
            <>When the client arrives, press <strong>Open session</strong>.</>,
            <>Mark them <strong>attended</strong>, write your <strong>notes</strong>, and record the <strong>follow-up</strong>.</>,
            <>Before you finish, check <strong>Follow-ups</strong> for any session still waiting for a decision.</>,
            <>Keep <strong>My availability</strong> up to date, and request leave early.</>,
          ]}
        />
        <Tip>Every session needs all three steps. Notes and the follow-up decision are what the clinic uses to plan the next visit.</Tip>
      </>
    ),
  },
  {
    id: "ps-day",
    group: "Getting started",
    icon: "dashboard",
    title: "My day",
    go: "Open My day",
    body: (
      <>
        <Steps
          items={[
            <><strong>Counters:</strong> appointments today, the next 7 days, follow-ups to review, open slots, sessions handled today, and follow-ups still waiting. Tap one to open the list.</>,
            <><strong>Next client:</strong> who is coming next, their service, and whether they have arrived. <strong>Open session</strong> starts it; <strong>Client profile</strong> opens their file.</>,
            <><strong>Today&apos;s schedule:</strong> each appointment in time order, confirmed or awaiting confirmation.</>,
            <><strong>Waiting for you:</strong> follow-ups you recommended that are not booked yet.</>,
            <><strong>Red alert:</strong> fewer than 4 sessions booked for the day. Staff are alerted to fill the open slots.</>,
            <><strong>Further down:</strong> upcoming appointments, incentive progress and weekly charts.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>10:00 am · Anjali Menon</span>
          <Badge tone="success">Confirmed</Badge>
        </div>
        <div>
          <span>2:00 pm · Nisha Thomas</span>
          <Badge tone="info">Awaiting</Badge>
        </div>
      </div>
    ),
  },

  /* ----- Sessions ----- */
  {
    id: "ps-session",
    group: "Sessions",
    icon: "note",
    title: "The session screen",
    go: "Open My day",
    body: (
      <>
        <p>Open it from My day, the Calendar, or a client&apos;s profile.</p>
        <Steps
          items={[
            <><strong>Left:</strong> the client&apos;s file: client ID, phone, number of sessions, booking notes, previous sessions and case sheets.</>,
            <><strong>Right, step 1:</strong> mark the client <strong>attended</strong> (or not).</>,
            <><strong>Step 2:</strong> write your session notes and save them.</>,
            <><strong>Step 3:</strong> record the follow-up.</>,
          ]}
        />
        <Tip>If the client arrives late, the CRM can move the session time so the next client is not affected.</Tip>
      </>
    ),
    preview: (
      <div className="hp-card">
        <div className="hp-card-title">Anjali Menon · 10:00 am</div>
        <Field label="1. Session" value="Attended" />
        <Field label="2. Session notes" value="Discussed sleep routine…" wide />
        <Field label="3. Follow-up" value="Needed · 6 Jan, 10:00" />
      </div>
    ),
  },
  {
    id: "ps-notes",
    group: "Sessions",
    icon: "note",
    title: "Session notes",
    go: "Open My day",
    body: (
      <>
        <Steps
          items={[
            <>Write the notes in step 2 of the session screen and press <strong>Save</strong>.</>,
            <>Earlier notes for the same client are listed on the left of the session screen.</>,
          ]}
        />
        <Tip>Your clinical notes are private: only you and clinic administrators can read them. Staff see only that the session happened.</Tip>
      </>
    ),
  },
  {
    id: "ps-follow-up",
    group: "Sessions",
    icon: "check",
    title: "Recording the follow-up",
    go: "Open Follow-ups",
    body: (
      <>
        <p>Step 3 of every session. Choose one:</p>
        <Steps
          items={[
            <><strong>Follow-up recommended:</strong> add the purpose and pick the date (and time if you know it). Staff then book it.</>,
            <><strong>No follow-up needed:</strong> pick or write the reason.</>,
            <><strong>Decision pending:</strong> if you need to think, or the client will let you know. Come back to it in Follow-ups.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card">
        <Field label="Purpose" value="Review progress" />
        <Field label="Date" value="6 Jan 2027" />
        <Field label="Time" value="10:00" />
        <div className="hp-card-foot">
          <span className="btn btn-sm btn-primary" aria-hidden="true">
            Save
          </span>
        </div>
      </div>
    ),
  },
  {
    id: "ps-followups-page",
    group: "Sessions",
    icon: "bell",
    title: "The Follow-ups page",
    go: "Open Follow-ups",
    body: (
      <>
        <p>
          Everything after your sessions, in three parts. <strong>Today</strong> and the date picker at the top change all three.
        </p>
        <Steps
          items={[
            <><strong>Follow-up decisions:</strong> sessions still waiting for step 3. Press <strong>Record follow-up decision</strong>. The Missed tab lists any you skipped.</>,
            <><strong>Recommendations:</strong> every follow-up you suggested: needs attention, scheduled, recommended but not booked, and completed. Press <strong>Show all recommendations</strong> to see every date.</>,
            <><strong>Follow-up records:</strong> what staff are doing about them: the next session booked or held, or a call to make (Contact client). Tabs: Today, Upcoming, Missed.</>,
          ]}
        />
        <Tip>A recommendation turns red when its date has passed and nothing is booked yet.</Tip>
      </>
    ),
  },

  /* ----- Clients ----- */
  {
    id: "ps-clients",
    group: "Clients",
    icon: "user",
    title: "My clients",
    go: "Open My clients",
    body: (
      <>
        <Steps
          items={[
            <>Lists everyone you see. Search by name, phone number or client ID.</>,
            <>Filter active or inactive clients, or pick a date.</>,
            <>Tap a client for their profile: contact details, care summary, upcoming appointments and the full appointment and session history.</>,
          ]}
        />
        <Tip>To move a client to another psychologist, ask the clinic team.</Tip>
      </>
    ),
  },
  {
    id: "ps-cases",
    group: "Clients",
    icon: "note",
    title: "Case sheets",
    go: "Open My clients",
    body: (
      <>
        <Steps
          items={[
            <>Upload a <strong>PDF</strong> or <strong>photos</strong> of a paper case sheet from the session screen or the client&apos;s profile.</>,
            <>Photos are joined into one PDF.</>,
            <>Open a case sheet from the same place to read it later.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>PDF · Intake case sheet.pdf</span>
          <span className="muted">1.2 MB</span>
        </div>
      </div>
    ),
  },

  /* ----- Schedule ----- */
  {
    id: "ps-calendar",
    group: "Schedule",
    icon: "calendar",
    title: "Calendar",
    go: "Open Calendar",
    body: (
      <>
        <Steps
          items={[
            <>Shows your appointments by <strong>week</strong>, with your working hours shaded. Switch to <strong>day</strong> or <strong>month</strong>.</>,
            <>Use the arrows or <strong>Today</strong> to move, or pick any date.</>,
            <>The panel on the right lists the chosen day&apos;s appointments.</>,
            <>Tap an appointment to open its session screen. A marked entry is a follow-up you recommended that is not booked yet.</>,
          ]}
        />
      </>
    ),
  },
  {
    id: "ps-hours",
    group: "Schedule",
    icon: "clock",
    title: "Working hours",
    go: "Open My availability",
    body: (
      <>
        <Steps
          items={[
            <><strong>My availability</strong> sets your weekly working hours. Clients can only be booked inside them.</>,
            <>Press <strong>Edit</strong> on a day to change its hours, or <strong>Turn off</strong> for a day you don&apos;t work.</>,
            <>Press <strong>+</strong> to add a second time slot on the same day, for example after a break.</>,
          ]}
        />
        <Tip>If you remove hours where sessions are already booked, tell the clinic team so they can move them.</Tip>
      </>
    ),
  },
  {
    id: "ps-leave",
    group: "Schedule",
    icon: "calendar",
    title: "Requesting leave",
    go: "Open My availability",
    body: (
      <>
        <Steps
          items={[
            <>In <strong>My availability</strong>, request leave for whole days or part of a day, with a reason.</>,
            <>The clinic team approves or declines it. You see the status: waiting for staff, approved, declined or withdrawn.</>,
            <>You can withdraw a request that is still pending.</>,
          ]}
        />
        <Tip>Ask at least two days ahead. Sessions already booked in that time are rescheduled by staff first.</Tip>
      </>
    ),
  },

  /* ----- Account ----- */
  {
    id: "ps-incentive",
    group: "Account",
    icon: "chart",
    title: "Incentives",
    go: "Open My profile",
    body: (
      <>
        <Steps
          items={[
            <><strong>Incentive</strong> in the top bar shows your completed sessions this month against the monthly goal.</>,
            <>Only <strong>completed</strong> sessions count, so mark every session attended.</>,
            <>Follow-up sessions can earn extra. <strong>My profile</strong> shows the breakdown for each month.</>,
            <>Once the clinic closes a month, its numbers are final.</>,
          ]}
        />
      </>
    ),
    preview: (
      <div className="hp-card hp-rows">
        <div>
          <span>Incentive</span>
          <b>28 / 110</b>
        </div>
      </div>
    ),
  },
  {
    id: "ps-account",
    group: "Account",
    icon: "user",
    title: "Profile, alerts and signing out",
    go: "Open My profile",
    body: (
      <>
        <Steps
          items={[
            <><strong>My profile</strong> shows your name, phone, status and sign-in email. To change them, contact the clinic admin. <strong>Change password</strong> is there too, and in the menu under your name.</>,
            <>The <strong>bell</strong> shows new bookings and changes to your appointments.</>,
            <>To log out, open the menu under your name (top right).</>,
          ]}
        />
      </>
    ),
  },
];
