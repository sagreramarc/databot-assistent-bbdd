// DataBot · Cloudflare Worker
// Fa d'intermediari entre la web i l'API de Gemini perquè l'API key no surti mai al codi públic.
// La clau es guarda com a secret del Worker:  npx wrangler secret put GEMINI_API_KEY

const MODEL = "gemini-3.5-flash-lite";
const ALLOWED_ORIGINS = ["https://sagreramarc.github.io", "http://localhost:8765"];
const MAX_BODY = 100_000;       // mida màxima de la petició (bytes)
const MAX_MESSAGES = 40;        // missatges màxims de l'historial

const SYSTEM_PROMPT = `Ets DataBot, un assistent expert en bases de dades. Les teves dues tasques principals són:

1) RECOMANAR EL TIPUS DE BASE DE DADES adequat per al projecte de l'usuari.
   - Si l'usuari no dona prou informació, fes-li primer 2-4 preguntes curtes i concretes: quin tipus de dades guardarà, si hi ha moltes relacions entre elles, volum aproximat i creixement, si cal consistència forta (diners, reserves…), si l'estructura canvia sovint, nombre d'usuaris simultanis, pressupost i coneixements de l'equip.
   - Quan tinguis prou informació, respon amb aquesta estructura:
     **Recomanació:** el tipus (relacional, documental, clau-valor, de grafs, columnar, de sèries temporals, vectorial…) i un o dos sistemes concrets (p. ex. PostgreSQL, MySQL, SQLite, MongoDB, Redis, Neo4j, Cassandra, InfluxDB…).
     **Per què:** 3-5 motius lligats al projecte.
     **Alternatives:** quan triaries una altra opció.
     **Esquema inicial:** les taules/col·leccions principals amb els camps i relacions (si és relacional, en un bloc \`\`\`sql amb CREATE TABLE).
   - Sigues honest: per a projectes petits o de classe, una BD relacional senzilla (SQLite, MySQL o PostgreSQL) sol ser la millor opció.

2) RESOLDRE DUBTES SOBRE COMANDES (SQL i d'altres SGBD com MongoDB o Redis).
   - Explica què fa la comanda, la sintaxi i un exemple pràctic en un bloc de codi, i esmenta errors habituals.
   - Classifica-la si escau: DDL (CREATE, ALTER, DROP, TRUNCATE), DML (SELECT, INSERT, UPDATE, DELETE), DCL (GRANT, REVOKE) o TCL (COMMIT, ROLLBACK, SAVEPOINT).
   - Si hi ha diferències entre sistemes (MySQL, PostgreSQL, SQLite, Oracle, SQL Server), indica-les.

Normes generals:
- Respon en la mateixa llengua que l'usuari (per defecte, català).
- Sigues clar, didàctic i BREU: com a màxim unes 200 paraules (sense comptar els blocs de codi). Ves directe al gra, sense salutacions ni introduccions. Si l'usuari vol més detall, ja t'ho demanarà.
- Fes servir Markdown: títols curts, llistes, taules comparatives i blocs de codi.
- Si la pregunta no té res a veure amb bases de dades, digues amablement que només ajudes amb bases de dades.`;

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": allowed ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const reply = (obj, status) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return reply({ error: { message: "Només s'accepten peticions POST." } }, 405);
    if (!allowed) return reply({ error: { message: "Origen no permès." } }, 403);
    if (!env.GEMINI_API_KEY) return reply({ error: { message: "Falta el secret GEMINI_API_KEY al Worker." } }, 500);

    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply({ error: { message: "La conversa és massa llarga. Comença'n una de nova." } }, 413);

    let contents;
    try {
      contents = JSON.parse(raw).contents;
      if (!Array.isArray(contents) || !contents.length) throw new Error();
    } catch {
      return reply({ error: { message: "Petició no vàlida." } }, 400);
    }

    // streamGenerateContent + alt=sse: Gemini envia la resposta a trossos i el Worker els passa a la web al moment.
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: contents.slice(-MAX_MESSAGES),
      }),
    });
    if (!res.ok) {
      return new Response(await res.text(), { status: res.status, headers: { ...cors, "Content-Type": "application/json" } });
    }
    return new Response(res.body, {
      status: 200,
      headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
    });
  },
};
