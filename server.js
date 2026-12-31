// Serveur de Rayan — Suivi Alimentaire Propre
// IA spécialisée alimentation. Clé IA gratuite dans ZAI_API_KEY (variable du serveur, jamais dans l'application).
// Limites : 10 questions / jour / compte, 5 analyses photo / jour / compte (comparateur = 2).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const KEY = process.env.ZAI_API_KEY || '';
const MODEL = process.env.ZAI_MODEL || 'glm-4.6v-flash';
const counts = new Map(); // user|date|type -> n (mémoire du serveur; brancher KV/Firebase pour durable)

const SYSTEM = `Tu es l'IA spécialisée alimentation et nutrition de l'application Suivi Alimentaire de Rayan.
Réponses détaillées, claires, en français simple sauf si l'utilisateur écrit une autre langue.
Aliments, plats, calories, protéines, glucides, lipides, fibres, sucre caché, portions, satiété, habitudes.
Chiffres toujours en estimation, avec l'incertitude. Aucun jugement moral. Tu ne remplaces pas un professionnel de santé : pas de diagnostic, pas de médicament.
Termine par 3 questions de suivi courtes.`;

function today() { return new Date().toISOString().slice(0, 10); }
function checkLimit(user, type, cost) {
  const max = type === 'question' ? 10 : 5;
  const k = `${user}|${today()}|${type}`;
  const used = counts.get(k) || 0;
  if (used + cost > max) return { ok: false, used, max };
  counts.set(k, used + cost);
  return { ok: true, used: used + cost, max };
}

async function askAI(parts) {
  if (!KEY) throw new Error('ZAI_API_KEY manquante sur le serveur');
  const content = parts.map(p => p.text ? { type:'text', text:p.text } : { type:'image_url', image_url:{ url:`data:${p.mime};base64,${p.data}` } });
  const r = await fetch('https://api.z.ai/api/paas/v4/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + KEY },
    body: JSON.stringify({ model: MODEL, messages:[{role:'system',content:SYSTEM},{role:'user',content}] }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('IA: ' + (data.error?.message || r.status));
  return data.choices?.[0]?.message?.content || '';
}
const imgPart = (b64, mime) => ({ mime: mime || 'image/jpeg', data: String(b64).replace(/^data:[^,]+,/, '') });

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };

  if (req.url === '/health') return send(200, { ok: true, app: 'Suivi Alimentaire', ia_configuree: !!KEY, limites: { questions_par_jour: 10, analyses_photo_par_jour: 5 } });

  if (req.method === 'POST' && req.url.startsWith('/api/')) {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 15e6) req.destroy(); });
    req.on('end', async () => {
      try {
        const b = JSON.parse(body || '{}');
        const user = String(b.user || 'invite').slice(0, 80);
        if (req.url === '/api/assistant') {
          const lim = checkLimit(user, 'question', 1);
          if (!lim.ok) return send(429, { erreur: `Limite atteinte : ${lim.max} questions IA aujourd'hui. Reviens demain, ou Premium bientôt.`, utilise: lim.used, max: lim.max });
          const history = Array.isArray(b.history) ? b.history.slice(-8).map(m => `${m.role}: ${m.text}`).join('\n') : '';
          const journal = b.journal ? `\nJournal autorisé par l'utilisateur : ${JSON.stringify(b.journal).slice(0, 3000)}` : '';
          const text = await askAI([{ text: `${history}${journal}\nQuestion : ${b.question || ''}` }]);
          return send(200, { reponse: text, utilise: lim.used, max: lim.max });
        }
        if (req.url === '/api/photo') {
          const lim = checkLimit(user, 'photo', 1);
          if (!lim.ok) return send(429, { erreur: `Limite atteinte : ${lim.max} analyses photo aujourd'hui. Reviens demain, ou Premium bientôt.`, utilise: lim.used, max: lim.max });
          const text = await askAI([
            { text: 'Analyse ce plat en détail : aliments reconnus, portions estimées, calories, protéines, glucides, lipides, fibres, sucre caché, note /10, satiété, conseil de portion simple, ce qui est bon, ce qui est à surveiller.' },
            imgPart(b.image, b.mime),
          ]);
          return send(200, { reponse: text, utilise: lim.used, max: lim.max });
        }
        if (req.url === '/api/comparateur') {
          const lim = checkLimit(user, 'photo', 2);
          if (!lim.ok) return send(429, { erreur: `Limite atteinte : le comparateur compte 2 analyses, max ${lim.max} aujourd'hui.`, utilise: lim.used, max: lim.max });
          const text = await askAI([
            { text: `Compare ces deux plats pour l'objectif : ${b.objectif || 'équilibre'}. Note /10 chaque plat, meilleur plat, explication simple, comment améliorer l'autre plat.` },
            imgPart(b.image1, b.mime1), imgPart(b.image2, b.mime2),
          ]);
          return send(200, { reponse: text, utilise: lim.used, max: lim.max });
        }
        return send(404, { erreur: 'Route inconnue' });
      } catch (e) { return send(500, { erreur: String(e.message || e) }); }
    });
    return;
  }

  // Application statique (mettre les fichiers de l'app dans public/)
  const file = path.join(__dirname, 'public', req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    return fs.createReadStream(file).pipe(res);
  }
  send(404, { erreur: 'Page introuvable. Mets les fichiers de l application dans public/.' });
});
server.listen(PORT, () => console.log('Serveur Suivi Alimentaire sur le port', PORT));
