"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useSpeechRecognition, useSpeechSynthesis, type ReplyLang, type VoiceLang } from "@/lib/speech";
import { Icon, cleanStoreName, verticalOf } from "@/components/ui";

type Msg = { role: "customer" | "assistant"; text: string; lang?: ReplyLang; at?: number; error?: boolean };

const WELCOME: Msg = {
  role: "assistant",
  text: "Assalam o Alaikum! Ask me about products, prices, delivery or COD. English, اردو and Roman Urdu are all fine. You can also tap the mic to speak.",
};

const SUGGESTIONS = [
  "How much is delivery?",
  "Return policy kya hai?",
  "COD available hai?",
  "ڈیلیوری میں کتنا وقت لگتا ہے؟",
  "Can you suggest something under Rs 5000?",
];

const VOICE_LANGS: [VoiceLang, string, string][] = [
  ["ur", "اردو", "Speak in Urdu (Urdu script)"],
  ["ro", "Roman", "Speak in Urdu, written as Roman Urdu"],
  ["en", "EN", "Speak in English"],
];

const time = (t?: number) => (t ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");

export default function ChatWidget({ storeId, storeName, vertical }: { storeId: string; storeName?: string; vertical?: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cid, setCid] = useState<string | undefined>();
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("ur");
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [voiceInfo, setVoiceInfo] = useState<string | null>(null); // informational, e.g. "using the browser voice"
  const bottom = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const v = verticalOf(vertical);

  const tts = useSpeechSynthesis();
  const stt = useSpeechRecognition((text) => send(text, true));
  // the mic switched to (or back from) the browser's own recognition: show it in the calm info line
  useEffect(() => { if (stt.notice) setVoiceInfo(stt.notice); }, [stt.notice]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy, stt.interim, stt.transcribing]);

  async function speakMsg(m: Msg, id: number) {
    if (tts.speakingId === id) { tts.cancel(); return; }
    const r = await tts.speak(m.text, id, m.lang);
    if (!r.ok) setNotice(r.error ?? "Could not play the voice.");
    else if (r.notice) setVoiceInfo(r.notice);        // switched to the browser voice: say so once, calmly
    else if (r.engine === "gemini") setVoiceInfo(null); // Gemini's voice is back
  }

  async function send(text: string, viaVoice = false) {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    setNotice(null);
    tts.cancel();
    const replyIdx = msgs.length + 1; // customer message lands at msgs.length, reply right after
    setMsgs((m) => [...m, { role: "customer", text: t, at: Date.now() }]);
    setBusy(true);
    try {
      const r = await api<{ reply: string; conversationId: string; lang?: ReplyLang }>(`/api/stores/${storeId}/chat`, { body: { message: t, conversationId: cid } });
      setCid(r.conversationId);
      const reply: Msg = { role: "assistant", text: r.reply, lang: r.lang, at: Date.now() };
      setMsgs((m) => [...m, reply]);
      // read the reply aloud if the user spoke, or turned on auto-read
      if (viaVoice || autoSpeak) speakMsg(reply, replyIdx);
    } catch (e: any) {
      setMsgs((m) => [...m, { role: "assistant", text: `Sorry, something went wrong: ${e.message}`, at: Date.now(), error: true }]);
    } finally {
      setBusy(false);
      if (!viaVoice) inputRef.current?.focus();
    }
  }

  function toggleMic() {
    if (stt.listening) { stt.stop(); return; }
    tts.cancel();
    setNotice(null);
    stt.start(voiceLang);
  }

  function newChat() {
    tts.cancel();
    setMsgs([WELCOME]);
    setCid(undefined);
    setNotice(null);
  }

  const status = stt.error ?? notice;
  const name = storeName ? cleanStoreName(storeName) : "Store assistant";

  return (
    <div className="card flex h-[calc(100dvh-13rem)] min-h-[30rem] flex-col overflow-hidden" style={{ boxShadow: "var(--shadow)" }}>
      {/* header */}
      <div className="flex items-center gap-3 border-b px-4 py-3" style={{ borderColor: "var(--line)", background: `linear-gradient(90deg, color-mix(in srgb, ${v.hue} 10%, var(--surface)), var(--surface))` }}>
        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xl" style={{ background: `color-mix(in srgb, ${v.hue} 18%, var(--surface))` }}>
          {v.emoji}
          <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2" style={{ background: "#22c55e", borderColor: "var(--surface)" }} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{name}</div>
          <div className="truncate text-xs muted">AI assistant · answers from the store&apos;s catalog</div>
        </div>
        {tts.supported && (
          <button
            type="button"
            className={`btn btn-sm ${autoSpeak ? "btn-primary" : ""}`}
            onClick={() => { setAutoSpeak((a) => !a); if (autoSpeak) tts.cancel(); }}
            aria-pressed={autoSpeak}
            title="Read every reply aloud"
          >
            <Icon name="volume" size={14} /> <span className="hidden sm:inline">Auto-read</span>
          </button>
        )}
        <button type="button" className="btn btn-sm btn-ghost" onClick={newChat} title="Start a new conversation" aria-label="New conversation">
          <Icon name="refresh" size={14} />
        </button>
      </div>

      {/* messages */}
      <div className="scroll-thin flex-1 space-y-4 overflow-y-auto px-4 py-5" aria-live="polite" style={{ background: "var(--bg)" }}>
        {msgs.map((m, i) => {
          const mine = m.role === "customer";
          const speaking = tts.speakingId === i;
          return (
            <div key={i} className={`fade-up flex items-end gap-2 ${mine ? "justify-end" : "justify-start"}`}>
              {!mine && (
                <span className="mb-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm" style={{ background: `color-mix(in srgb, ${v.hue} 15%, var(--surface))` }}>{v.emoji}</span>
              )}
              <div className={`flex max-w-[80%] flex-col ${mine ? "items-end" : "items-start"}`}>
                <div
                  dir="auto"
                  className={`whitespace-pre-wrap px-3.5 py-2.5 text-[0.92rem] leading-relaxed shadow-sm ${mine ? "rounded-2xl rounded-br-md" : "rounded-2xl rounded-bl-md"}`}
                  style={
                    mine ? { background: "var(--brand)", color: "var(--brand-ink)" }
                    : m.error ? { background: "var(--bad-soft)", color: "var(--bad)" }
                    : { background: "var(--surface)", border: "1px solid var(--line)" }
                  }
                >
                  {m.text}
                </div>
                <div className="mt-1 flex items-center gap-2 px-1 text-[0.7rem] muted">
                  {time(m.at)}
                  {!mine && !m.error && tts.supported && (
                    <button
                      type="button"
                      onClick={() => speakMsg(m, i)}
                      className="inline-flex items-center gap-1 rounded px-1 hover:underline"
                      style={speaking ? { color: "var(--brand)" } : undefined}
                      aria-label={speaking ? "Stop reading" : "Read aloud"}
                    >
                      {speaking ? <><span className="eq"><i /><i /><i /></span> Stop</> : <><Icon name="volume" size={12} /> Listen</>}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {stt.listening && (
          <div className="flex justify-end">
            <div dir="auto" className="max-w-[80%] rounded-2xl rounded-br-md border border-dashed px-3.5 py-2.5 text-sm italic" style={{ borderColor: "var(--brand)", color: "var(--muted)", background: "var(--brand-soft)" }}>
              {stt.interim || "Listening…"}
            </div>
          </div>
        )}
        {stt.transcribing && (
          <div className="flex justify-end">
            <div className="flex items-center gap-2 rounded-2xl rounded-br-md px-3.5 py-2.5 text-sm muted" style={{ background: "var(--surface-2)" }}>
              <span className="dots flex gap-1"><span /><span /><span /></span> Transcribing your voice…
            </div>
          </div>
        )}
        {busy && (
          <div className="flex items-end gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-full text-sm" style={{ background: `color-mix(in srgb, ${v.hue} 15%, var(--surface))` }}>{v.emoji}</span>
            <div className="dots flex gap-1 rounded-2xl rounded-bl-md border px-4 py-3.5" style={{ background: "var(--surface)", borderColor: "var(--line)" }} aria-label="Assistant is typing">
              <span /><span /><span />
            </div>
          </div>
        )}

        {msgs.length <= 1 && !busy && (
          <div className="pt-2">
            <div className="mb-2 text-xs font-semibold muted">Try asking</div>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" dir="auto" onClick={() => send(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
        <div ref={bottom} />
      </div>

      {/* status line */}
      {status && (
        <div className="flex items-start gap-2 border-t px-4 py-2 text-xs" style={{ borderColor: "var(--line)", background: "var(--bad-soft)", color: "var(--bad)" }}>
          <Icon name="alert" size={14} style={{ marginTop: 1, flexShrink: 0 }} />
          <span className="flex-1">{status}</span>
          {!stt.error && <button onClick={() => setNotice(null)} aria-label="Dismiss" className="opacity-70 hover:opacity-100"><Icon name="x" size={14} /></button>}
        </div>
      )}
      {!status && voiceInfo && (
        <div className="flex items-start gap-2 border-t px-4 py-2 text-xs muted" style={{ borderColor: "var(--line)", background: "var(--surface-2)" }} role="status">
          <Icon name="volume" size={14} style={{ marginTop: 1, flexShrink: 0 }} />
          <span className="flex-1">{voiceInfo}</span>
          <button onClick={() => setVoiceInfo(null)} aria-label="Dismiss" className="opacity-70 hover:opacity-100"><Icon name="x" size={14} /></button>
        </div>
      )}

      {/* composer */}
      <form className="border-t p-3" style={{ borderColor: "var(--line)" }} onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <div className="flex items-center gap-2 rounded-2xl border p-1.5 pl-2 transition-shadow focus-within:shadow-[var(--ring)]" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          {stt.supported && (
            <button
              type="button"
              onClick={toggleMic}
              disabled={busy || stt.transcribing}
              className={`btn btn-icon shrink-0 ${stt.listening ? "recording" : ""}`}
              aria-label={stt.listening ? "Stop listening" : "Speak your message"}
              title={stt.listening ? "Stop" : `Speak (${VOICE_LANGS.find((l) => l[0] === voiceLang)?.[2]})${stt.engine === "browser" ? " · browser speech recognition" : ""}`}
            >
              <Icon name={stt.listening ? "stop" : "mic"} size={18} />
            </button>
          )}
          <input
            ref={inputRef}
            className="min-w-0 flex-1 bg-transparent px-1 py-2 text-[0.95rem] outline-none placeholder:text-[var(--muted)]"
            dir="auto"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={stt.listening ? "Listening…" : "Type a message…  پیغام لکھیں"}
            maxLength={800}
            aria-label="Message"
          />
          <button className="btn btn-primary btn-icon shrink-0" disabled={busy || !input.trim()} aria-label="Send">
            <Icon name="send" size={17} />
          </button>
        </div>
        {stt.supported && (
          <div className="mt-2 flex items-center justify-between gap-2 px-1 text-xs muted">
            <div className="flex items-center gap-2">
              <span>Voice language</span>
              <div className="seg" role="group" aria-label="Voice input language">
                {VOICE_LANGS.map(([id, label, hint]) => (
                  <button key={id} type="button" aria-pressed={voiceLang === id} onClick={() => setVoiceLang(id)} disabled={stt.listening || stt.transcribing} title={hint}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <span className="hidden sm:inline">Uncertain questions go to the store team</span>
          </div>
        )}
      </form>
    </div>
  );
}
