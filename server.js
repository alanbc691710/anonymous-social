// Anonymous Social — standalone server.
// No accounts, no passwords, no email. A persona is identified only by a
// random token stored in the browser's localStorage.
// Anonymity is enforced HERE, on the server: hidden names and bios are never
// sent to another person's client until that pair has traded 50 messages.

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'app-data.json');
const REVEAL_AT = 50;

const AGE_GROUPS = ['13-17', '18-24', '25-34', '35+'];
const GENDERS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'];

app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- data store (JSON file, atomic writes) ----------
function emptyData() {
  return { personas: [], conversations: [], reports: [], blocks: [] };
}

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    return emptyData();
  }
}

function saveData(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// ---------- helpers ----------
function getToken(req) {
  return req.get('x-token') || req.query.token || '';
}

function findPersona(data, token) {
  if (!token) return null;
  return data.personas.find((p) => p.token === token) || null;
}

function newCodename(data) {
  // Stranger #NNNN, unique per persona.
  for (let i = 0; i < 100; i++) {
    const n = 1000 + Math.floor(Math.random() * 9000);
    const name = 'Stranger #' + n;
    if (!data.personas.some((p) => p.codename === name)) return name;
  }
  return 'Stranger #' + Date.now().toString().slice(-4);
}

// The ONLY view of another person the server ever sends before a reveal.
function publicView(persona) {
  return {
    id: persona.id,
    codename: persona.codename,
    ageGroup: persona.ageGroup,
    gender: persona.gender,
  };
}

// Full view of a person, only ever sent to themselves or to a partner
// after their conversation has been revealed.
function revealedView(persona) {
  return {
    id: persona.id,
    codename: persona.codename,
    ageGroup: persona.ageGroup,
    gender: persona.gender,
    name: persona.name,
    bio: persona.bio,
  };
}

function conversationBetween(data, aId, bId) {
  return data.conversations.find(
    (c) =>
      (c.participants[0] === aId && c.participants[1] === bId) ||
      (c.participants[0] === bId && c.participants[1] === aId)
  );
}

function isBlocked(data, aId, bId) {
  return data.blocks.some(
    (b) =>
      (b.blockerId === aId && b.blockedId === bId) ||
      (b.blockerId === bId && b.blockedId === aId)
  );
}

function requireAuth(req, res) {
  const data = loadData();
  const me = findPersona(data, getToken(req));
  if (!me) {
    res.status(401).json({ error: 'No persona. Join first.' });
    return null;
  }
  return { data, me };
}

// ---------- join / identity ----------
app.post('/api/join', (req, res) => {
  const { name, bio, ageGroup, gender } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > 40) {
    return res.status(400).json({ error: 'Display name is required (max 40 characters).' });
  }
  if (bio && (typeof bio !== 'string' || bio.length > 200)) {
    return res.status(400).json({ error: 'Bio must be 200 characters or fewer.' });
  }
  if (!AGE_GROUPS.includes(ageGroup)) {
    return res.status(400).json({ error: 'Pick a valid age group.' });
  }
  if (!GENDERS.includes(gender)) {
    return res.status(400).json({ error: 'Pick a valid gender option.' });
  }

  const data = loadData();
  const persona = {
    id: crypto.randomUUID(),
    token: crypto.randomUUID(),
    codename: newCodename(data),
    name: name.trim(),
    bio: (bio || '').trim(),
    ageGroup,
    gender,
    createdAt: new Date().toISOString(),
  };
  data.personas.push(persona);
  saveData(data);
  res.json({ token: persona.token, persona: revealedView(persona) });
});

app.get('/api/me', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  res.json({ persona: revealedView(auth.me) });
});

app.patch('/api/me', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const { name, bio } = req.body || {};
  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) {
      return res.status(400).json({ error: 'Display name is required (max 40 characters).' });
    }
    me.name = name.trim();
  }
  if (bio !== undefined) {
    if (typeof bio !== 'string' || bio.length > 200) {
      return res.status(400).json({ error: 'Bio must be 200 characters or fewer.' });
    }
    me.bio = bio.trim();
  }
  saveData(data);
  res.json({ persona: revealedView(me) });
});

// ---------- directory ----------
// Only people in YOUR age group. Age groups never mix.
// Never includes names or bios.
app.get('/api/people', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;

  const people = data.personas
    .filter((p) => p.id !== me.id)
    .filter((p) => p.ageGroup === me.ageGroup)
    .filter((p) => !isBlocked(data, me.id, p.id))
    .map((p) => {
      const convo = conversationBetween(data, me.id, p.id);
      return {
        ...publicView(p),
        conversationId: convo ? convo.id : null,
        messageCount: convo ? convo.messages.length : 0,
        revealed: convo ? convo.revealed : false,
      };
    });

  res.json({ people });
});

// ---------- conversations ----------
app.get('/api/conversations', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;

  const mine = data.conversations
    .filter((c) => c.participants.includes(me.id) && !c.ended)
    .map((c) => {
      const partnerId = c.participants.find((id) => id !== me.id);
      const partner = data.personas.find((p) => p.id === partnerId);
      const last = c.messages[c.messages.length - 1];
      return {
        id: c.id,
        partner: partner ? (c.revealed ? revealedView(partner) : publicView(partner)) : null,
        messageCount: c.messages.length,
        revealed: c.revealed,
        lastMessageText: last ? last.text : '',
        lastMessageAt: last ? last.at : c.createdAt,
      };
    })
    .sort((a, b) => new Date(b.lastMessageAt) - new Date(a.lastMessageAt));

  res.json({ conversations: mine });
});

app.post('/api/conversations', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const { withPersonaId } = req.body || {};
  const other = data.personas.find((p) => p.id === withPersonaId);
  if (!other) return res.status(404).json({ error: 'Person not found.' });
  if (other.id === me.id) return res.status(400).json({ error: 'You cannot chat with yourself.' });
  if (other.ageGroup !== me.ageGroup) {
    return res.status(403).json({ error: 'Age groups never mix.' });
  }
  if (isBlocked(data, me.id, other.id)) {
    return res.status(403).json({ error: 'This conversation is not available.' });
  }

  let convo = conversationBetween(data, me.id, other.id);
  if (!convo) {
    convo = {
      id: crypto.randomUUID(),
      participants: [me.id, other.id],
      messages: [],
      revealed: false,
      ended: false,
      createdAt: new Date().toISOString(),
    };
    data.conversations.push(convo);
    saveData(data);
  }
  res.json({ conversationId: convo.id });
});

app.get('/api/conversations/:id/messages', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const convo = data.conversations.find((c) => c.id === req.params.id);
  if (!convo || !convo.participants.includes(me.id)) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  if (convo.ended) {
    return res.status(403).json({ error: 'This conversation has ended.' });
  }
  const partnerId = convo.participants.find((id) => id !== me.id);
  const partner = data.personas.find((p) => p.id === partnerId);
  res.json({
    conversationId: convo.id,
    revealed: convo.revealed,
    messageCount: convo.messages.length,
    partner: partner ? (convo.revealed ? revealedView(partner) : publicView(partner)) : null,
    messages: convo.messages.map((m) => ({
      id: m.id,
      from: m.senderId === me.id ? 'me' : 'them',
      text: m.text,
      at: m.at,
    })),
  });
});

app.post('/api/conversations/:id/messages', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const convo = data.conversations.find((c) => c.id === req.params.id);
  if (!convo || !convo.participants.includes(me.id)) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  if (convo.ended) {
    return res.status(403).json({ error: 'This conversation has ended.' });
  }
  const { text } = req.body || {};
  if (!text || typeof text !== 'string' || !text.trim() || text.trim().length > 1000) {
    return res.status(400).json({ error: 'Message text is required (max 1000 characters).' });
  }

  convo.messages.push({
    id: crypto.randomUUID(),
    senderId: me.id,
    text: text.trim(),
    at: new Date().toISOString(),
  });

  let justRevealed = false;
  if (!convo.revealed && convo.messages.length >= REVEAL_AT) {
    convo.revealed = true;
    justRevealed = true;
  }
  saveData(data);

  const partnerId = convo.participants.find((id) => id !== me.id);
  const partner = data.personas.find((p) => p.id === partnerId);
  res.json({
    messageCount: convo.messages.length,
    revealed: convo.revealed,
    justRevealed,
    partner: partner ? (convo.revealed ? revealedView(partner) : publicView(partner)) : null,
  });
});

// ---------- report / block ----------
app.post('/api/conversations/:id/report', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const convo = data.conversations.find((c) => c.id === req.params.id);
  if (!convo || !convo.participants.includes(me.id)) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  const reportedId = convo.participants.find((id) => id !== me.id);
  const reason = typeof (req.body || {}).reason === 'string' ? req.body.reason.slice(0, 500) : '';
  data.reports.push({
    id: crypto.randomUUID(),
    reporterId: me.id,
    reportedId,
    conversationId: convo.id,
    reason,
    at: new Date().toISOString(),
  });
  saveData(data);
  res.json({ ok: true });
});

app.post('/api/conversations/:id/block', (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const { data, me } = auth;
  const convo = data.conversations.find((c) => c.id === req.params.id);
  if (!convo || !convo.participants.includes(me.id)) {
    return res.status(404).json({ error: 'Conversation not found.' });
  }
  const blockedId = convo.participants.find((id) => id !== me.id);
  if (!data.blocks.some((b) => b.blockerId === me.id && b.blockedId === blockedId)) {
    data.blocks.push({ blockerId: me.id, blockedId, at: new Date().toISOString() });
  }
  convo.ended = true;
  convo.blockedBy = me.id;
  saveData(data);
  res.json({ ok: true });
});

// ---------- health ----------
app.get('/api/health', (req, res) => res.json({ ok: true, revealAt: REVEAL_AT }));

app.listen(PORT, () => {
  console.log('Anonymous Social running on http://localhost:' + PORT);
});
