// SeatRush frontend (plain JavaScript, no framework).
// The server enforces every rule (seats, ownership, expiry, idempotency);
// this page only shows what the API returns and sends the user's actions.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
};

const state = {
  session: store.get('session'), // { token, user }
  events: [],
  filter: 'all',
  search: '',
  view: 'home',
  bookings: [],
  ticketFilter: 'all',
  hold: null, // active hold { ...booking, deadline, ttl }
  openEventId: null,
  qty: 1,
  pending: null, // action to run after login
  signup: false,
};

// ---------------- icons ----------------
const I = {
  cal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  seat: '<svg viewBox="0 0 24 24"><path d="M6 11V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5"/><path d="M4 11h16v5H4zM6 16v4M18 16v4"/></svg>',
  ticket: '<svg viewBox="0 0 24 24"><path d="M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z"/><path d="M14 7v10" stroke-dasharray="2 2"/></svg>',
  music: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  code: '<svg viewBox="0 0 24 24"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/></svg>',
  sport: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3a15 15 0 0 1 0 18M3 12h18M5.5 5.5c3 2 10 2 13 0M5.5 18.5c3-2 10-2 13 0"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  hash: '<svg viewBox="0 0 24 24"><path d="M5 9h14M5 15h14M10 3 8 21M16 3l-2 18"/></svg>',
};

// ---------------- helpers ----------------
async function api(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(state.session ? { Authorization: `Bearer ${state.session.token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.session) {
    logout(true);
    toast('Your session ended. Please log in again.', 'error');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

function toast(text, type = '') {
  const t = $('#toast');
  t.textContent = text;
  t.className = `toast ${type}`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 3800);
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const grad = (id) => `g${Number(id) % 5}`;
const monthOf = (iso) => new Date(iso).toLocaleString('en-IN', { month: 'short' }).toUpperCase();
const dayOf = (iso) => new Date(iso).getDate();
const longDate = (iso) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const timeOf = (iso) => new Date(iso).toLocaleString('en-IN', { hour: 'numeric', minute: '2-digit' });
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
// Picks a category and artwork from the event name (display only)
function category(ev) {
  const t = `${ev.name} ${ev.venue}`.toLowerCase();
  if (/cultural|carnival/.test(t)) return { label: 'Festival', icon: I.spark };
  if (/music|concert|night|dj|band|sunburn|singer|live/.test(t)) return { label: 'Music', icon: I.music };
  if (/workshop|hackathon|code|coding|ai|tech|dev|bootcamp|lab/.test(t)) return { label: 'Tech', icon: I.code };
  if (/talk|conference|summit|startup|seminar|meetup|networking|lecture/.test(t)) return { label: 'Talk', icon: I.mic };
  if (/cricket|football|match|sports|marathon|run|tournament/.test(t)) return { label: 'Sports', icon: I.sport };
  if (/fest|festival|cultural|carnival|celebration|party/.test(t)) return { label: 'Festival', icon: I.spark };
  return { label: 'Event', icon: I.ticket };
}
const isFast = (ev) => ev.available > 0 && ev.available <= Math.max(3, ev.capacity * 0.2);

// One idempotency key per booking, reused if the confirm is retried (G3)
function keyFor(bookingId) {
  const keys = store.get('confirmKeys') || {};
  if (!keys[bookingId]) {
    keys[bookingId] = crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`;
    store.set('confirmKeys', keys);
  }
  return keys[bookingId];
}

// ---------------- navigation ----------------
function go(where) {
  if (where === 'tickets' && !state.session) return openAuth('login', () => go('tickets'));
  const view = where === 'tickets' ? 'tickets' : 'home';
  state.view = view;
  $('#home-view').classList.toggle('hidden', view !== 'home');
  $('#tickets-view').classList.toggle('hidden', view !== 'tickets');
  $$('.nl').forEach((a) => a.classList.toggle('active', a.dataset.go === where || (where === 'home' && a.dataset.go === 'home')));
  if (view === 'tickets') {
    window.scrollTo({ top: 0 });
    loadTickets();
  } else if (where === 'events' || where === 'how') {
    requestAnimationFrame(() => $(`#${where}`).scrollIntoView({ behavior: 'smooth' }));
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-go]');
  if (link) {
    e.preventDefault();
    go(link.dataset.go);
  }
});

function renderNav() {
  const s = state.session;
  $$('.guest-only').forEach((el) => el.classList.toggle('hidden', !!s));
  $$('.auth-only').forEach((el) => el.classList.toggle('hidden', !s));
  $$('.org-only').forEach((el) => el.classList.toggle('hidden', !s || s.user.role !== 'organiser'));
  if (s) {
    $('#user-name').textContent = s.user.name;
    $('#user-role').textContent = s.user.role;
    $('#avatar').textContent = (s.user.name || '?').trim().charAt(0).toUpperCase();
  }
}

// ---------------- modals ----------------
function openModal(id) {
  $(`#${id}`).classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}
function closeModal(id) {
  $(`#${id}`).classList.add('hidden');
  if (!$$('.modal').some((m) => !m.classList.contains('hidden'))) document.body.style.overflow = '';
  if (id === 'modal-event') state.openEventId = null;
}
$$('.modal').forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target === m || e.target.closest('[data-close]')) closeModal(m.id);
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = $$('.modal').filter((m) => !m.classList.contains('hidden')).pop();
  if (open) closeModal(open.id);
});

// ---------------- auth ----------------
function setAuthMode(signup, role) {
  state.signup = signup;
  $('#tab-login').classList.toggle('active', !signup);
  $('#tab-signup').classList.toggle('active', signup);
  $('#name-row').classList.toggle('hidden', !signup);
  $('#role-row').classList.toggle('hidden', !signup);
  $('#auth-title').textContent = signup ? 'Create your account' : 'Welcome back';
  $('#auth-sub').textContent = signup ? 'Book seats or host your own events.' : 'Log in to hold and book seats.';
  $('#auth-submit').textContent = signup ? 'Create account' : 'Log in';
  $('#auth-form [name=password]').autocomplete = signup ? 'new-password' : 'current-password';
  if (role) $(`#auth-form [name=role][value=${role}]`).checked = true;
}
function openAuth(mode = 'login', then = null, role = null) {
  state.pending = then;
  setAuthMode(mode === 'signup', role);
  openModal('modal-auth');
  setTimeout(() => $(mode === 'signup' ? '#auth-form [name=name]' : '#auth-form [name=email]').focus(), 50);
}
$$('[data-auth]').forEach((b) => (b.onclick = () => openAuth(b.dataset.auth)));
$('#tab-login').onclick = () => setAuthMode(false);
$('#tab-signup').onclick = () => setAuthMode(true);

$('#auth-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const btn = $('#auth-submit');
  btn.disabled = true;
  try {
    state.session = state.signup
      ? await api('POST', '/api/auth/signup', f)
      : await api('POST', '/api/auth/login', { email: f.email, password: f.password });
    store.set('session', state.session);
    e.target.reset();
    closeModal('modal-auth');
    renderNav();
    toast(`Hi ${state.session.user.name}! You're logged in.`, 'success');
    await syncBookings();
    refreshAll();
    const next = state.pending;
    state.pending = null;
    if (next) next();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
};

function logout(silent = false) {
  state.session = null;
  state.hold = null;
  state.bookings = [];
  store.del('session');
  renderNav();
  renderHoldBar();
  if (state.view === 'tickets') go('home');
  if (state.openEventId) loadEventDetail(state.openEventId);
  loadEvents();
  if (!silent) toast('Logged out');
}
$('#logout').onclick = () => logout();

// ---------------- host an event ----------------
function hostEvent() {
  const s = state.session;
  if (!s) return openAuth('signup', hostEvent, 'organiser');
  if (s.user.role !== 'organiser') return toast('Only organiser accounts can host events. Register a new account as "Host events".', 'error');
  openModal('modal-host');
}
$('#host-btn').onclick = hostEvent;
$('#hero-host').onclick = hostEvent;

$('#host-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try {
    const startsAt = new Date(f.starts_at);
    if (Number.isNaN(startsAt.getTime())) throw new Error('Pick a start date and time');
    const { event } = await api('POST', '/api/events', {
      name: f.name,
      venue: f.venue,
      starts_at: startsAt.toISOString(),
      capacity: Number(f.capacity),
    });
    e.target.reset();
    closeModal('modal-host');
    toast(`"${event.name}" is live with ${event.capacity} seats`, 'success');
    await loadEvents();
    go('events');
  } catch (err) {
    toast(err.message, 'error');
  }
};

// ---------------- events list ----------------
async function loadEvents() {
  if (!state.session) {
    // The spec: only signed-in users can list events
    state.events = [];
    $('#stat-events').textContent = '—';
    $('#stat-seats').textContent = '—';
    $('#event-grid').innerHTML = `
      <div class="empty guest-cta">
        <span class="brand-mark big">${I.ticket}</span>
        <b>Log in to see live events</b>
        Create a free account to browse events, see the live seat map and book seats.
        <div class="cta-row">
          <button class="btn primary" data-auth-open="signup">Create account</button>
          <button class="btn outline" data-auth-open="login">Log in</button>
        </div>
      </div>`;
    return;
  }
  try {
    const { events } = await api('GET', '/api/events');
    state.events = events;
    renderEvents();
    renderHeroStats();
  } catch (err) {
    $('#event-grid').innerHTML = `<div class="empty"><b>Could not load events</b>${esc(err.message)}</div>`;
  }
}

function renderHeroStats() {
  const ev = state.events;
  $('#stat-events').textContent = ev.length;
  $('#stat-seats').textContent = ev.reduce((s, e) => s + e.available, 0).toLocaleString('en-IN');
  const next = ev.find((e) => e.available > 0) || ev[0];
  if (next) {
    $('#art-title').textContent = next.name;
    $('#art-sub').textContent = `${longDate(next.starts_at)} · ${next.venue || 'Venue TBA'}`;
    $('#art-live').textContent = `${next.available} seats left right now`;
  }
}

function eventCard(ev) {
  const tag = !ev.available
    ? '<span class="tag sold">Sold out</span>'
    : isFast(ev)
      ? '<span class="tag fast">🔥 Filling fast</span>'
      : '<span class="tag">Open</span>';
  const pb = (ev.booked / ev.capacity) * 100;
  const ph = (ev.held / ev.capacity) * 100;
  return `
    <article class="ev" data-open="${ev.id}" tabindex="0" role="button" aria-label="Open ${esc(ev.name)}">
      <div class="cover ${grad(ev.id)}">
        <div class="date-tile"><span class="m">${monthOf(ev.starts_at)}</span><span class="d">${dayOf(ev.starts_at)}</span></div>
        ${tag}
        <span class="rings"></span>
        <span class="big-icon">${category(ev).icon}</span>
        <span class="cat">${category(ev).label}</span>
      </div>
      <div class="ev-body">
        <h3>${esc(ev.name)}</h3>
        <div class="facts">
          <span>${I.cal}${longDate(ev.starts_at)} · ${timeOf(ev.starts_at)}</span>
          <span>${I.pin}${esc(ev.venue || 'Venue to be announced')}</span>
          <span>${I.user}Hosted by ${esc(ev.organiser_name)}</span>
        </div>
        <div>
          <div class="avail"><span><b class="${ev.available ? '' : 'zero'}">${ev.available}</b> of ${ev.capacity} seats left</span><span>${ev.held ? `${ev.held} on hold` : ''}</span></div>
          <div class="meter" style="margin-top:8px"><div class="bk" style="width:${pb}%"></div><div class="hd" style="width:${ph}%"></div></div>
        </div>
        <div class="ev-foot"><button class="btn ${ev.available ? 'primary' : 'outline'}">${ev.available ? 'View seats' : 'View seat map'} ${I.arrow}</button></div>
      </div>
    </article>`;
}

function renderEvents() {
  const q = state.search.trim().toLowerCase();
  const list = state.events.filter((ev) => {
    if (q && !`${ev.name} ${ev.venue} ${ev.organiser_name}`.toLowerCase().includes(q)) return false;
    if (state.filter === 'open') return ev.available > 0;
    if (state.filter === 'fast') return isFast(ev);
    if (state.filter === 'soldout') return ev.available === 0;
    return true;
  });
  const box = $('#event-grid');
  if (!state.events.length) {
    const org = state.session && state.session.user.role === 'organiser';
    box.innerHTML = `<div class="empty"><b>No upcoming events yet</b>${org ? 'Click "Host event" to publish the first one.' : 'Check back soon - organisers are setting things up.'}</div>`;
    return;
  }
  box.innerHTML = list.length
    ? list.map(eventCard).join('')
    : '<div class="empty"><b>No events match</b>Try another search or filter.</div>';
}

$('#event-grid').addEventListener('click', (e) => {
  const auth = e.target.closest('[data-auth-open]');
  if (auth) return openAuth(auth.dataset.authOpen, () => go('events'));
  const card = e.target.closest('[data-open]');
  if (card) openEvent(Number(card.dataset.open));
});
$('#event-grid').addEventListener('keydown', (e) => {
  const card = e.target.closest('[data-open]');
  if (card && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openEvent(Number(card.dataset.open));
  }
});
$('#search').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderEvents();
});
$$('#filters [data-filter]').forEach((c) => {
  c.onclick = () => {
    state.filter = c.dataset.filter;
    $$('#filters .chip').forEach((x) => x.classList.toggle('active', x === c));
    renderEvents();
  };
});

// ---------------- event detail + live seat map ----------------
function openEvent(id) {
  if (!state.session) return openAuth('login', () => openEvent(id));
  state.openEventId = id;
  state.qty = 1;
  $('#event-detail').innerHTML = '<div style="padding:60px"><div class="skeleton" style="height:300px"></div></div>';
  openModal('modal-event');
  loadEventDetail(id);
}

function seatMap(seats) {
  const n = seats.length;
  const cols = n <= 12 ? n : n <= 60 ? 10 : n <= 200 ? 16 : n <= 400 ? 20 : 30;
  const small = n > 400;
  const rowName = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(65 + Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
  let html = '';
  for (let r = 0; r * cols < n; r += 1) {
    html += `<span class="row-label">${rowName(r)}</span>`;
    for (const s of seats.slice(r * cols, r * cols + cols)) {
      const label = s.mine ? 'Yours' : s.s === 'AVAILABLE' ? 'Available' : s.s === 'HELD' ? 'On hold' : 'Booked';
      html += `<span class="seat ${s.s}${s.mine ? ' mine' : ''}" title="Seat ${s.n} · ${label}">${s.n}</span>`;
    }
  }
  return `<div class="seatmap${small ? ' small' : ''}" style="grid-template-columns: 18px repeat(${cols}, auto)">${html}</div>`;
}

async function loadEventDetail(id) {
  try {
    const [{ event, books }, { seats }] = await Promise.all([api('GET', `/api/events/${id}`), api('GET', `/api/events/${id}/seats`)]);
    if (state.openEventId !== id) return;
    renderEventDetail(event, books, seats);
  } catch (err) {
    if (state.openEventId !== id) return;
    $('#event-detail').innerHTML = `<button class="close" data-close>×</button><div class="empty" style="margin:40px"><b>Could not open this event</b>${esc(err.message)}</div>`;
  }
}

function renderEventDetail(ev, books, seats) {
  const max = Math.min(10, ev.available);
  if (state.qty > Math.max(1, max)) state.qty = Math.max(1, max);
  const hold = state.hold && state.hold.event_id === ev.id ? state.hold : null;
  const mineConfirmed = seats.filter((s) => s.mine && s.s === 'BOOKED').map((s) => s.n);

  let side;
  if (hold) {
    side = `
      <div class="my-hold">
        <small>YOUR HOLD · SEATS ${hold.seat_numbers.join(', ')}</small>
        <div class="clock" data-clock>${mmss(holdLeft())}</div>
        <button class="btn success block" data-confirm="${hold.id}">${I.check} Confirm booking</button>
        <button class="btn ghost-light block" data-cancel="${hold.id}">Release seats</button>
      </div>
      <p class="note">Confirm before the timer ends, or the seats go back on sale automatically.</p>`;
  } else if (!ev.available) {
    side = '<div class="empty" style="padding:24px"><b>Sold out</b>Seats may free up when holds expire - this page updates live.</div>';
  } else {
    side = `
      <span class="side-label">How many seats?</span>
      <div class="qty">
        <button data-qty="-1" ${state.qty <= 1 ? 'disabled' : ''} aria-label="Fewer seats">−</button>
        <b>${state.qty}</b>
        <button data-qty="1" ${state.qty >= max ? 'disabled' : ''} aria-label="More seats">+</button>
      </div>
      <button class="btn primary block" data-hold="${ev.id}">${state.session ? `Hold ${state.qty} seat${state.qty > 1 ? 's' : ''}` : 'Log in to hold seats'} ${I.arrow}</button>
      <p class="note">Best available seats are assigned automatically and held for you for 2 minutes. Up to 10 seats per hold.</p>`;
  }

  $('#event-detail').innerHTML = `
    <button class="close" data-close aria-label="Close">×</button>
    <div class="ed-cover ${grad(ev.id)}">
      <span class="big-icon">${category(ev).icon}</span>
      ${!ev.available ? '<span class="tag sold">Sold out</span>' : isFast(ev) ? '<span class="tag fast">🔥 Filling fast</span>' : '<span class="tag">Open for booking</span>'}
      <h2>${esc(ev.name)}</h2>
      <div class="facts">
        <span>${I.cal}${longDate(ev.starts_at)} · ${timeOf(ev.starts_at)}</span>
        <span>${I.pin}${esc(ev.venue || 'Venue to be announced')}</span>
        <span>${I.user}Hosted by ${esc(ev.organiser_name)}</span>
      </div>
    </div>
    <div class="ed-body">
      <div class="ed-map">
        <div class="map-head">
          <h3>Live seat map</h3>
          <div class="legend">
            <span><i style="background:#d1fae5;border:1.5px solid #6ee7b7"></i>Available</span>
            <span><i style="background:#fde68a;border:1.5px solid #f59e0b"></i>On hold</span>
            <span><i style="background:#c7d2fe;border:1.5px solid #818cf8"></i>Booked</span>
            <span><i style="background:linear-gradient(135deg,#4f46e5,#ec4899)"></i>Yours</span>
          </div>
        </div>
        <div class="stage">STAGE</div>
        <div class="seat-scroll">${seatMap(seats)}</div>
      </div>
      <div class="ed-side">
        <div class="stats3">
          <div class="s-ok"><b>${ev.available}</b><small>AVAILABLE</small></div>
          <div class="s-hd"><b>${ev.held}</b><small>ON HOLD</small></div>
          <div class="s-bk"><b>${ev.booked}</b><small>BOOKED</small></div>
        </div>
        ${books.reconciled ? `<span class="recon">${I.check} Seats reconciled: ${books.capacity} = ${ev.available} + ${books.active_holds} + ${books.confirmed_bookings}</span>` : ''}
        ${mineConfirmed.length ? `<span class="recon">🎟️ You have seats ${mineConfirmed.join(', ')} booked here</span>` : ''}
        ${side}
      </div>
    </div>`;
}

$('#event-detail').addEventListener('click', (e) => {
  const q = e.target.closest('[data-qty]');
  if (q) {
    state.qty += Number(q.dataset.qty);
    return loadEventDetail(state.openEventId);
  }
  const h = e.target.closest('[data-hold]');
  if (h) return holdSeats(Number(h.dataset.hold));
  const c = e.target.closest('[data-confirm]');
  if (c) return confirmBooking(Number(c.dataset.confirm));
  const x = e.target.closest('[data-cancel]');
  if (x) return cancelBooking(Number(x.dataset.cancel));
});

// ---------------- hold / confirm / cancel ----------------
function setHold(booking) {
  if (!booking) {
    state.hold = null;
  } else {
    const ttl = Math.max(1, Math.round((new Date(booking.expires_at) - new Date(booking.created_at)) / 1000)) || 120;
    state.hold = { ...booking, ttl, deadline: Date.now() + booking.seconds_left * 1000 };
  }
  renderHoldBar();
}
const holdLeft = () => (state.hold ? Math.max(0, Math.round((state.hold.deadline - Date.now()) / 1000)) : 0);

async function holdSeats(eventId) {
  if (!state.session) return openAuth('login', () => openEvent(eventId));
  if (state.hold && state.hold.event_id !== eventId) {
    toast('You already have an active hold. Confirm or release it first.', 'error');
    return;
  }
  try {
    const { booking } = await api('POST', `/api/events/${eventId}/holds`, { count: state.qty });
    setHold(booking);
    toast(`Seats ${booking.seat_numbers.join(', ')} are held for you. Confirm within 2 minutes!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
  refreshAll();
}

async function confirmBooking(id) {
  try {
    const { booking } = await api('POST', `/api/bookings/${id}/confirm`, null, { 'Idempotency-Key': keyFor(id) });
    toast(`🎉 Booked! Seats ${booking.seat_numbers.join(', ')} are yours.`, 'success');
    if (state.hold && state.hold.id === id) setHold(null);
  } catch (err) {
    toast(err.message, 'error');
    if (err.status === 410 && state.hold && state.hold.id === id) setHold(null);
  }
  await syncBookings();
  refreshAll();
}

async function cancelBooking(id) {
  const b = state.bookings.find((x) => x.id === id) || state.hold;
  const what = b && b.status === 'CONFIRMED' ? 'Cancel this booking and give the seats back?' : 'Release these seats?';
  if (!window.confirm(what)) return;
  try {
    await api('POST', `/api/bookings/${id}/cancel`);
    toast('Done - the seats are back on sale.');
    if (state.hold && state.hold.id === id) setHold(null);
  } catch (err) {
    toast(err.message, 'error');
  }
  await syncBookings();
  refreshAll();
}

function renderHoldBar() {
  const bar = $('#hold-bar');
  const h = state.hold;
  if (!h) {
    bar.classList.add('hidden');
    return;
  }
  const left = holdLeft();
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <div class="ring ${left <= 20 ? 'low' : ''}" style="--p:${(left / h.ttl) * 100}"><span>${mmss(left)}</span></div>
    <div class="hb-text">
      <small>SEATS ON HOLD</small>
      <b>${esc(h.event_name)}</b>
      <span>Seat${h.seat_count > 1 ? 's' : ''} ${h.seat_numbers.join(', ')} · confirm before the timer ends</span>
    </div>
    <div class="hb-actions">
      <button class="btn ghost-light" data-bar-cancel="${h.id}">Release</button>
      <button class="btn success" data-bar-confirm="${h.id}">${I.check} Confirm</button>
    </div>`;
}
$('#hold-bar').addEventListener('click', (e) => {
  const c = e.target.closest('[data-bar-confirm]');
  if (c) return confirmBooking(Number(c.dataset.barConfirm));
  const x = e.target.closest('[data-bar-cancel]');
  if (x) return cancelBooking(Number(x.dataset.barCancel));
});

function tick() {
  if (!state.hold) return;
  const left = holdLeft();
  if (left === 0) {
    toast('Your hold expired - the seats went back on sale.', 'error');
    setHold(null);
    syncBookings().then(refreshAll);
    return;
  }
  const ring = $('#hold-bar .ring');
  if (ring) {
    ring.style.setProperty('--p', (left / state.hold.ttl) * 100);
    ring.classList.toggle('low', left <= 20);
    ring.querySelector('span').textContent = mmss(left);
  }
  const clock = $('[data-clock]');
  if (clock) clock.textContent = mmss(left);
}

// ---------------- my tickets ----------------
async function syncBookings() {
  if (!state.session) return;
  try {
    const { bookings } = await api('GET', '/api/bookings/mine');
    state.bookings = bookings;
    const active = bookings.find((b) => b.status === 'HELD' && b.seconds_left > 0);
    if (active && (!state.hold || state.hold.id !== active.id)) setHold(active);
    if (!active && state.hold) setHold(null);
  } catch {
    /* shown elsewhere */
  }
}

async function loadTickets() {
  await syncBookings();
  renderTickets();
}

function renderTickets() {
  const tf = state.ticketFilter;
  const list = state.bookings.filter((b) =>
    tf === 'all' ? true : tf === 'ended' ? ['CANCELLED', 'EXPIRED'].includes(b.status) : b.status === tf
  );
  const box = $('#tickets');
  if (!state.bookings.length) {
    box.innerHTML = `<div class="empty"><b>No tickets yet</b>Find an event you like and hold your first seats.<div style="margin-top:16px"><button class="btn primary" data-go="events">Explore events ${I.arrow}</button></div></div>`;
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="empty"><b>Nothing here</b>No tickets in this filter.</div>';
    return;
  }
  box.innerHTML = list
    .map((b) => {
      const ended = ['CANCELLED', 'EXPIRED'].includes(b.status);
      const label = { CONFIRMED: '✓ CONFIRMED', HELD: '⏳ ON HOLD', CANCELLED: 'CANCELLED', EXPIRED: 'EXPIRED' }[b.status];
      return `
      <article class="tk${ended ? ' ended' : ''}">
        <div class="tk-date ${grad(b.event_id)}">
          <span class="m">${monthOf(b.starts_at)}</span><span class="d">${dayOf(b.starts_at)}</span><span class="t">${timeOf(b.starts_at)}</span>
        </div>
        <div class="tk-main">
          <span class="status ${b.status}">${label}</span>
          <h3>${esc(b.event_name)}</h3>
          <div class="facts">
            <span>${I.cal}${longDate(b.starts_at)}</span>
            <span>${I.pin}${esc(b.venue || 'Venue to be announced')}</span>
            <span>${I.hash}Booking #${b.id}</span>
            ${b.status === 'HELD' ? `<span>⏱️ Expires in ${b.seconds_left}s</span>` : ''}
          </div>
          <div class="tk-actions">
            ${b.status === 'HELD' ? `<button class="btn success" data-tk-confirm="${b.id}">${I.check} Confirm</button>` : ''}
            ${b.status === 'HELD' || b.status === 'CONFIRMED' ? `<button class="btn danger" data-tk-cancel="${b.id}">${b.status === 'HELD' ? 'Release' : 'Cancel booking'}</button>` : ''}
            <button class="btn outline" data-tk-open="${b.event_id}">View seat map</button>
          </div>
        </div>
        <div class="tk-stub">
          <small>SEAT${b.seat_count > 1 ? 'S' : ''}</small>
          <span class="seats-no">${b.seat_numbers.join(', ')}</span>
          <div class="barcode"></div>
        </div>
      </article>`;
    })
    .join('');
}
$('#tickets').addEventListener('click', (e) => {
  const c = e.target.closest('[data-tk-confirm]');
  if (c) return confirmBooking(Number(c.dataset.tkConfirm));
  const x = e.target.closest('[data-tk-cancel]');
  if (x) return cancelBooking(Number(x.dataset.tkCancel));
  const o = e.target.closest('[data-tk-open]');
  if (o) return openEvent(Number(o.dataset.tkOpen));
});
$$('#ticket-filters [data-tf]').forEach((c) => {
  c.onclick = () => {
    state.ticketFilter = c.dataset.tf;
    $$('#ticket-filters .chip').forEach((x) => x.classList.toggle('active', x === c));
    renderTickets();
  };
});

// ---------------- live refresh ----------------
function refreshAll() {
  loadEvents();
  if (state.openEventId) loadEventDetail(state.openEventId);
  if (state.view === 'tickets') renderTickets();
}

setInterval(tick, 1000);
setInterval(async () => {
  if (document.hidden) return;
  if (state.view === 'tickets') await loadTickets();
  else if (state.session) await syncBookings();
  if (state.view === 'home') loadEvents();
  if (state.openEventId) loadEventDetail(state.openEventId);
}, 5000);

// ---------------- start ----------------
renderNav();
$('#event-grid').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
loadEvents();
syncBookings();
