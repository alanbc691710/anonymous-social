// Anonymous Social — browser client.
// The persona token lives in localStorage. No passwords, no email.
const API = '';
const REVEAL_AT = 50;

const $ = (id) => document.getElementById(id);
let token = localStorage.getItem('anonSocialToken') || '';
let me = null;
let currentConvo = null;
let pollTimer = null;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 3500);
}

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'x-token': token, ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showView(name) {
  for (const v of ['join', 'directory', 'chats', 'chat', 'profile']) {
    $('view-' + v).hidden = v !== name;
  }
  $('top-actions').hidden = name === 'join';
  if (name !== 'chat') stopPolling();
}

// ---------- chips ----------
function chipGroup(el, onPick) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    el.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    onPick(b.dataset.value);
  });
}
let joinAge = '', joinGender = '';
chipGroup($('join-age'), (v) => { joinAge = v; });
chipGroup($('join-gender'), (v) => { joinGender = v; });

// ---------- join ----------
$('join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('join-error');
  err.hidden = true;
  if (!joinAge || !joinGender) {
    err.textContent = 'Pick an age group and a gender option.';
    err.hidden = false;
    return;
  }
  try {
    const { token: t, persona } = await api('/api/join', {
      method: 'POST',
      body: JSON.stringify({
        name: $('join-name').value,
        bio: $('join-bio').value,
        ageGroup: joinAge,
        gender: joinGender,
      }),
    });
    token = t;
    localStorage.setItem('anonSocialToken', token);
    me = persona;
    toast('Welcome, ' + persona.codename + ' — nobody can see your real name yet.');
    await enterApp();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  }
});

// ---------- boot ----------
async function boot() {
  if (!token) { showView('join'); return; }
  try {
    const { persona } = await api('/api/me');
    me = persona;
    await enterApp();
  } catch (ex) {
    token = '';
    localStorage.removeItem('anonSocialToken');
    showView('join');
  }
}

async function enterApp() {
  $('dir-age').textContent = '· ' + me.ageGroup;
  await loadDirectory();
  showView('directory');
}

// ---------- directory ----------
async function loadDirectory() {
  const { people } = await api('/api/people');
  const grid = $('people-grid');
  grid.innerHTML = '';
  $('people-empty').hidden = people.length > 0;
  for (const p of people) {
    const card = document.createElement('div');
    card.className = 'card';
    const pct = Math.min(100, Math.round((p.messageCount / REVEAL_AT) * 100));
    card.innerHTML =
      '<div class="avatar">?</div>' +
      '<div class="card-name">' + escapeHtml(p.codename) + '</div>' +
      '<div class="card-tags">' + escapeHtml(p.ageGroup) + ' · ' + escapeHtml(p.gender) + '</div>' +
      (p.conversationId
        ? '<div class="mini-meter"><div style="width:' + pct + '%"></div></div>' +
          '<div class="mini-label">' + p.messageCount + ' / ' + REVEAL_AT + ' messages' +
          (p.revealed ? ' · revealed' : '') + '</div>'
        : '<div class="mini-label">No chat yet — tap to say hi.</div>');
    card.addEventListener('click', () => openChatWith(p.id));
    grid.appendChild(card);
  }
}

async function openChatWith(personId) {
  const { conversationId } = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({ withPersonaId: personId }),
  });
  openChat(conversationId);
}

// ---------- chats list ----------
async function loadChats() {
  const { conversations } = await api('/api/conversations');
  const list = $('chats-list');
  list.innerHTML = '';
  $('chats-empty').hidden = conversations.length > 0;
  $('chat-badge').hidden = conversations.length === 0;
  $('chat-badge').textContent = conversations.length || '';
  for (const c of conversations) {
    const row = document.createElement('button');
    row.className = 'chat-row';
    const name = c.revealed && c.partner.name ? c.partner.name : c.partner.codename;
    row.innerHTML =
      '<div class="avatar">?</div>' +
      '<div class="grow"><div class="chat-name">' + escapeHtml(name) + '</div>' +
      '<div class="last">' + escapeHtml(c.lastMessageText || 'No messages yet') + '</div></div>' +
      '<div class="mini-label">' + c.messageCount + '/' + REVEAL_AT + '</div>';
    row.addEventListener('click', () => openChat(c.id));
    list.appendChild(row);
  }
}

// ---------- chat ----------
async function openChat(convoId) {
  currentConvo = convoId;
  showView('chat');
  await refreshChat();
  startPolling();
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => { if (currentConvo) refreshChat(true); }, 3000);
}

async function refreshChat(quiet) {
  try {
    const data = await api('/api/conversations/' + currentConvo + '/messages');
    const p = data.partner;
    $('chat-name').textContent = data.revealed && p.name ? p.name : p.codename;
    $('chat-sub').textContent = p.ageGroup + ' · ' + p.gender +
      (data.revealed && p.bio ? ' · ' + p.bio : '');
    $('meter-fill').style.width = Math.min(100, (data.messageCount / REVEAL_AT) * 100) + '%';
    $('meter-label').textContent = data.revealed
      ? 'Identities revealed · ' + data.messageCount + ' messages'
      : data.messageCount + ' / ' + REVEAL_AT + ' messages — ' +
        (REVEAL_AT - data.messageCount) + ' more to reveal identities';
    $('reveal-note').hidden = !data.revealed;
    const box = $('messages');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = '';
    for (const m of data.messages) {
      const b = document.createElement('div');
      b.className = 'bubble' + (m.from === 'me' ? ' me' : '');
      b.innerHTML = escapeHtml(m.text) +
        '<span class="time">' + new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '</span>';
      box.appendChild(b);
    }
    if (atBottom || !quiet) box.scrollTop = box.scrollHeight;
  } catch (ex) {
    if (!quiet) toast(ex.message);
  }
}

$('send-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('send-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try {
    const res = await api('/api/conversations/' + currentConvo + '/messages', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    if (res.justRevealed) {
      toast('🎉 50 messages! Your identities are now revealed to each other.');
    }
    await refreshChat();
  } catch (ex) {
    toast(ex.message);
  }
});

$('chat-back').addEventListener('click', async () => {
  currentConvo = null;
  await loadChats();
  showView('chats');
});

$('chat-report').addEventListener('click', async () => {
  if (!currentConvo) return;
  const reason = prompt('What happened? (optional — this goes to the moderators)');
  if (reason === null) return;
  try {
    await api('/api/conversations/' + currentConvo + '/report', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    toast('Reported. A moderator will review this person.');
  } catch (ex) {
    toast(ex.message);
  }
});

$('chat-block').addEventListener('click', async () => {
  if (!currentConvo) return;
  if (!confirm('Block this person? They will disappear from your directory and this chat will end.')) return;
  try {
    await api('/api/conversations/' + currentConvo + '/block', { method: 'POST' });
    toast('Blocked.');
    currentConvo = null;
    await loadChats();
    showView('chats');
  } catch (ex) {
    toast(ex.message);
  }
});

// ---------- nav ----------
$('nav-directory').addEventListener('click', async () => { await loadDirectory(); showView('directory'); });
$('nav-chats').addEventListener('click', async () => { await loadChats(); showView('chats'); });
$('nav-profile').addEventListener('click', () => {
  $('profile-codename').textContent = me.codename;
  $('profile-tags').textContent = me.ageGroup + ' · ' + me.gender;
  $('profile-name').value = me.name;
  $('profile-bio').value = me.bio || '';
  $('profile-ok').hidden = true;
  $('profile-error').hidden = true;
  showView('profile');
});

$('profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('profile-error').hidden = true;
  $('profile-ok').hidden = true;
  try {
    const { persona } = await api('/api/me', {
      method: 'PATCH',
      body: JSON.stringify({ name: $('profile-name').value, bio: $('profile-bio').value }),
    });
    me = persona;
    $('profile-ok').hidden = false;
  } catch (ex) {
    const err = $('profile-error');
    err.textContent = ex.message;
    err.hidden = false;
  }
});

$('leave-btn').addEventListener('click', () => {
  if (!confirm('This erases your persona from this browser. You would have to join again as someone new. Continue?')) return;
  token = '';
  localStorage.removeItem('anonSocialToken');
  me = null;
  showView('join');
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

boot();
