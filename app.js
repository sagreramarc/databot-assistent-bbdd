/* DataBot — Assistent de bases de dades amb Google Gemini */
(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Configuració
  // ---------------------------------------------------------------------------
  // La web parla amb un Cloudflare Worker, que és qui guarda l'API key i el system prompt.
  const WORKER_URL = "https://databot-proxy.sagreramarc.workers.dev";
  const MODEL = "gemini-3.5-flash-lite";



  const $ = (id) => document.getElementById(id);
  const els = {
    messages: $("messages"), welcome: $("welcome"), input: $("input"), composer: $("composer"),
    sendBtn: $("sendBtn"), statusDot: $("statusDot"), statusText: $("statusText"),
    clearChat: $("clearChat"), sidebar: $("sidebar"), toggleSidebar: $("toggleSidebar"),
  };

  let history = []; // historial de la conversa en format Gemini (contents)
  let busy = false;

  // ---------------------------------------------------------------------------
  // Gemini
  // ---------------------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Envia la conversa al Worker. La resposta arriba en streaming (SSE): cada tros de text
   * es passa a onText(textAcumulat) perquè la web el pugui anar mostrant en directe.
   */
  async function callGemini(contents, onText) {
    let res;
    // Si Gemini està saturat (500/503), es torna a provar fins a 3 cops amb una espera creixent.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        res = await fetch(WORKER_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents }),
        });
      } catch {
        throw new Error("No s'ha pogut connectar amb el servidor del bot. Comprova la connexió a Internet.");
      }
      if (![500, 503].includes(res.status) || attempt === 3) break;
      els.statusText.textContent = `Gemini està saturat, ho torno a provar (${attempt + 1}/3)…`;
      await sleep(1500 * (attempt + 1));
    }

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const apiMsg = data?.error?.message || res.statusText;
      const reason = data?.error?.details?.find((d) => d.reason)?.reason || "";
      const hint = {
        400: "La petició no és vàlida o l'API key del servidor no és correcta.",
        413: "La conversa és massa llarga. Prem «Nova conversa».",
        401: "Google no accepta l'API key del servidor (potser s'ha desactivat).",
        403: "L'API key no té permís per a aquest model o l'API no està activada al projecte.",
        404: `El model "${MODEL}" no existeix o no està disponible.`,
        429: "S'ha superat la quota gratuïta. Espera uns segons i torna-ho a provar.",
        503: "Ara mateix Gemini està saturat (problema temporal de Google). Torna-ho a provar d'aquí a una estona.",
      }[res.status] || "Error de l'API de Gemini.";
      throw new Error(`${hint}\n(${res.status}${reason ? " · " + reason : ""}) ${apiMsg}`);
    }

    let text = "";
    let signature = null;
    let finishReason = "";
    const handleChunk = (data) => {
      if (data.error) throw new Error(`Error de l'API de Gemini: ${data.error.message}`);
      const cand = data.candidates?.[0];
      if (cand?.finishReason) finishReason = cand.finishReason;
      for (const part of cand?.content?.parts || []) {
        if (part.thoughtSignature) signature = part.thoughtSignature; // Gemini 3 la necessita a l'historial
        if (part.text && !part.thought) text += part.text;
      }
      onText(text);
    };

    if ((res.headers.get("Content-Type") || "").includes("text/event-stream")) {
      // Lectura del flux SSE: blocs separats per una línia en blanc, cadascun amb "data: {json}".
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let sep;
        while ((sep = buffer.indexOf("\n\n")) !== -1) {
          const event = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const json = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
          if (json) handleChunk(JSON.parse(json));
        }
      }
    } else {
      handleChunk(await res.json()); // format antic (sense streaming)
    }

    if (!text) throw new Error(`Gemini no ha retornat cap resposta (${finishReason || "resposta buida"}).`);
    const part = { text };
    if (signature) part.thoughtSignature = signature;
    return { parts: [part], text };
  }

  // ---------------------------------------------------------------------------
  // UI del xat
  // ---------------------------------------------------------------------------
  const scrollDown = () => { els.messages.scrollTop = els.messages.scrollHeight; };

  function addMessage(role, text) {
    els.welcome?.remove();
    const msg = document.createElement("div");
    msg.className = `msg ${role}`;
    msg.innerHTML = `<div class="avatar">${role === "user" ? "🧑" : role === "error" ? "⚠" : "⛁"}</div><div class="bubble"></div>`;
    const bubble = msg.querySelector(".bubble");
    if (text !== undefined) bubble.textContent = text;
    els.messages.appendChild(msg);
    scrollDown();
    return bubble;
  }

  function renderMarkdown(target, md) {
    target.innerHTML = DOMPurify.sanitize(marked.parse(md));
    // Botó "Copiar" a cada bloc de codi
    target.querySelectorAll("pre > code").forEach((code) => {
      const btn = document.createElement("button");
      btn.className = "copy-btn"; btn.type = "button"; btn.textContent = "Copiar";
      btn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(code.textContent);
        btn.textContent = "Copiat ✓";
        setTimeout(() => (btn.textContent = "Copiar"), 1500);
      });
      code.parentElement.appendChild(btn);
    });
  }

  function setBusy(b) { busy = b; els.sendBtn.disabled = b; updateStatus(); }

  function updateStatus() {
    els.statusDot.className = "dot" + (busy ? " busy" : " ok");
    els.statusText.textContent = busy ? "Pensant…" : "Llest · Gemini 3.5 Flash Lite";
  }

  async function send(text) {
    text = text.trim();
    if (busy || !text) return;

    addMessage("user", text);
    history.push({ role: "user", parts: [{ text }] });
    setBusy(true);

    const bubble = addMessage("bot");
    bubble.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';

    // Es redibuixa com a molt un cop per fotograma mentre arriba el text.
    let pending = null;
    const showPartial = (partial) => {
      pending = partial;
      requestAnimationFrame(() => {
        if (pending === null) return;
        renderMarkdown(bubble, pending);
        pending = null;
        scrollDown();
      });
    };

    try {
      const { parts, text: answer } = await callGemini(history, showPartial);
      history.push({ role: "model", parts });
      pending = null;
      renderMarkdown(bubble, answer);
    } catch (err) {
      pending = null;
      history.pop(); // treu la pregunta sense resposta perquè l'historial no quedi trencat
      bubble.closest(".msg").remove();
      addMessage("error", err.message);
    } finally {
      setBusy(false);
      scrollDown();
    }
  }

  // ---------------------------------------------------------------------------
  // Esdeveniments
  // ---------------------------------------------------------------------------
  els.composer.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = els.input.value;
    els.input.value = "";
    autoResize();
    send(text);
  });

  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); els.composer.requestSubmit(); }
  });

  function autoResize() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 180) + "px";
  }
  els.input.addEventListener("input", autoResize);

  els.sidebar.addEventListener("click", (e) => {
    if (e.target.tagName === "BUTTON" && e.target.closest("[data-group]")) {
      els.sidebar.classList.remove("open");
      send(e.target.textContent);
    }
  });

  els.toggleSidebar.addEventListener("click", () => els.sidebar.classList.toggle("open"));

  els.clearChat.addEventListener("click", () => {
    history = [];
    els.messages.innerHTML = "";
    addMessage("bot").textContent = "Conversa nova. Explica'm el teu projecte o pregunta'm una comanda.";
  });

  updateStatus();
})();
