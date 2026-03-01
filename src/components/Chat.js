import { useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { streamChat, chatWithCsvTools, chatWithPlotTool, CODE_KEYWORDS } from '../services/gemini';
import { parseCsvToRows, executeTool, computeDatasetSummary, enrichWithEngagement, buildSlimCsv } from '../services/csvTools';
import { executePlotMetricVsTime } from '../services/plotTools';
import { executePlayVideo } from '../services/playVideoTools';
import { executeComputeStatsJson } from '../services/jsonStatsTools';
import {
  getSessions,
  createSession,
  deleteSession,
  saveMessage,
  loadMessages,
  generateImage,
} from '../services/mongoApi';
import EngagementChart from './EngagementChart';
import MetricVsTimeChart from './MetricVsTimeChart';
import VideoCard from './VideoCard';
import './Chat.css';

// ── Helpers ───────────────────────────────────────────────────────────────────

const chatTitle = () => {
  const d = new Date();
  return `Chat · ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

// Encode a string to base64 safely (handles unicode/emoji in tweet text etc.)
const toBase64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};

// Format stats numbers for display (integers with commas, decimals rounded)
const formatStatNumber = (n) => {
  if (n == null || Number.isNaN(n)) return '—';
  const num = Number(n);
  if (Number.isInteger(num)) return num.toLocaleString();
  return num.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 0 });
};

// Summarize JSON for prompt (structure + truncated string for context/code)
const jsonSummary = (data) => {
  if (Array.isArray(data)) return { structure: `Array with ${data.length} items`, type: 'array' };
  if (data && typeof data === 'object') {
    const keys = Object.keys(data);
    return { structure: `Object with keys: ${keys.join(', ')}`, type: 'object', keys };
  }
  return { structure: String(data), type: 'other' };
};

const stringifyJsonForPrompt = (data, maxChars = 18000) => {
  try {
    const s = JSON.stringify(data, null, 2);
    return s.length <= maxChars ? s : s.slice(0, maxChars) + '\n... [truncated]';
  } catch {
    return String(data);
  }
};

const parseCSV = (text) => {
  const lines = text.split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
  const rowCount = lines.length - 1;

  // Short human-readable preview (header + first 5 rows) for context
  const preview = lines.slice(0, 6).join('\n');

  // Full CSV as base64 — avoids ALL string-escaping issues in Python code execution
  // (tweet text with quotes, apostrophes, emojis, etc. all break triple-quoted strings)
  const raw = text.length > 500000 ? text.slice(0, 500000) : text;
  const base64 = toBase64(raw);
  const truncated = text.length > 500000;

  return { headers, rowCount, preview, base64, truncated };
};

// Extract plain text from a message (for history only — never returns base64)
const messageText = (m) => {
  if (m.parts) return m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  return m.content || '';
};

// ── Structured part renderer (code execution responses) ───────────────────────

function StructuredParts({ parts }) {
  return (
    <>
      {parts.map((part, i) => {
        if (part.type === 'text' && part.text?.trim()) {
          return (
            <div key={i} className="part-text">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
            </div>
          );
        }
        if (part.type === 'code') {
          return (
            <div key={i} className="part-code">
              <div className="part-code-header">
                <span className="part-code-lang">
                  {part.language === 'PYTHON' ? 'Python' : part.language}
                </span>
              </div>
              <pre className="part-code-body">
                <code>{part.code}</code>
              </pre>
            </div>
          );
        }
        if (part.type === 'result') {
          const ok = part.outcome === 'OUTCOME_OK';
          return (
            <div key={i} className="part-result">
              <div className="part-result-header">
                <span className={`part-result-badge ${ok ? 'ok' : 'err'}`}>
                  {ok ? '✓ Output' : '✗ Error'}
                </span>
              </div>
              <pre className="part-result-body">{part.output}</pre>
            </div>
          );
        }
        if (part.type === 'image') {
          return (
            <img
              key={i}
              src={`data:${part.mimeType};base64,${part.data}`}
              alt="Generated plot"
              className="part-image"
            />
          );
        }
        return null;
      })}
    </>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function Chat({ user, onLogout }) {
  const username = user?.username ?? '';
  const displayName = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || null;
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [images, setImages] = useState([]);
  const [csvContext, setCsvContext] = useState(null);     // pending attachment chip
  const [sessionCsvRows, setSessionCsvRows] = useState(null);    // parsed rows for JS tools
  const [sessionCsvHeaders, setSessionCsvHeaders] = useState(null); // headers for tool routing
  const [csvDataSummary, setCsvDataSummary] = useState(null);    // auto-computed column stats summary
  const [sessionSlimCsv, setSessionSlimCsv] = useState(null);   // key-columns CSV string sent directly to Gemini
  const [sessionJsonContext, setSessionJsonContext] = useState(null); // { name, data } — loaded JSON for conversation
  const [streaming, setStreaming] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [openMenuId, setOpenMenuId] = useState(null);
  // Generate image tool
  const [showImageGenPanel, setShowImageGenPanel] = useState(false);
  const [imageGenPrompt, setImageGenPrompt] = useState('');
  const [imageGenAnchor, setImageGenAnchor] = useState(null); // { data, mimeType }
  const [imageGenLoading, setImageGenLoading] = useState(false);
  const [lightboxImage, setLightboxImage] = useState(null); // { data, mimeType } for modal
  const [lightboxChart, setLightboxChart] = useState(null); // { data, metric, timeField } for metric_vs_time
  const [showPlotPanel, setShowPlotPanel] = useState(false);
  const [showPlayVideoPanel, setShowPlayVideoPanel] = useState(false);
  const [playVideoTitleQuery, setPlayVideoTitleQuery] = useState('');
  const [showStatsPanel, setShowStatsPanel] = useState(false);

  const bottomRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(false);
  const fileInputRef = useRef(null);
  // Set to true immediately before setActiveSessionId() is called during a send
  // so the messages useEffect knows to skip the reload (streaming is in progress).
  const justCreatedSessionRef = useRef(false);

  // On login: load sessions from DB; 'new' means an unsaved pending chat
  useEffect(() => {
    const init = async () => {
      const list = await getSessions(username);
      setSessions(list);
      setActiveSessionId('new'); // always start with a fresh empty chat on login
    };
    init();
  }, [username]);

  useEffect(() => {
    if (!activeSessionId || activeSessionId === 'new') {
      setMessages([]);
      return;
    }
    // If a session was just created during an active send, messages are already
    // in state and streaming is in progress — don't wipe them.
    if (justCreatedSessionRef.current) {
      justCreatedSessionRef.current = false;
      return;
    }
    setMessages([]);
    loadMessages(activeSessionId).then(setMessages);
  }, [activeSessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (!openMenuId) return;
    const handler = () => setOpenMenuId(null);
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [openMenuId]);

  // ── Session management ──────────────────────────────────────────────────────

  const handleNewChat = () => {
    setActiveSessionId('new');
    setMessages([]);
    setInput('');
    setImages([]);
    setCsvContext(null);
    setSessionCsvRows(null);
    setSessionCsvHeaders(null);
    setSessionJsonContext(null);
  };

  const handleSelectSession = (sessionId) => {
    if (sessionId === activeSessionId) return;
    setActiveSessionId(sessionId);
    setInput('');
    setImages([]);
    setCsvContext(null);
    setSessionCsvRows(null);
    setSessionCsvHeaders(null);
    setSessionJsonContext(null);
  };

  const handleDeleteSession = async (sessionId, e) => {
    e.stopPropagation();
    setOpenMenuId(null);
    await deleteSession(sessionId);
    const remaining = sessions.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    if (activeSessionId === sessionId) {
      setActiveSessionId(remaining.length > 0 ? remaining[0].id : 'new');
      setMessages([]);
    }
  };

  // ── File handling ───────────────────────────────────────────────────────────

  const fileToBase64 = (file) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(file);
    });

  const fileToText = (file) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsText(file);
    });

  const handleDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    const files = [...e.dataTransfer.files];

    const csvFiles = files.filter((f) => f.name.endsWith('.csv') || f.type === 'text/csv');
    const jsonFiles = files.filter((f) => f.name.endsWith('.json') || f.type === 'application/json');
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));

    if (csvFiles.length > 0) {
      const file = csvFiles[0];
      const text = await fileToText(file);
      const parsed = parseCSV(text);
      if (parsed) {
        setCsvContext({ name: file.name, ...parsed });
        const raw = parseCsvToRows(text);
        const { rows, headers } = enrichWithEngagement(raw.rows, raw.headers);
        setSessionCsvHeaders(headers);
        setSessionCsvRows(rows);
        setCsvDataSummary(computeDatasetSummary(rows, headers));
        setSessionSlimCsv(buildSlimCsv(rows, headers));
      }
    }

    if (jsonFiles.length > 0) {
      try {
        const file = jsonFiles[0];
        const text = await fileToText(file);
        const data = JSON.parse(text);
        setSessionJsonContext({ name: file.name, data });
      } catch (_) {
        console.warn('Invalid JSON file');
      }
    }

    if (imageFiles.length > 0) {
      const newImages = await Promise.all(
        imageFiles.map(async (f) => ({
          data: await fileToBase64(f),
          mimeType: f.type,
          name: f.name,
        }))
      );
      setImages((prev) => [...prev, ...newImages]);
    }
  };

  const handleFileSelect = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';

    const csvFiles = files.filter((f) => f.name.endsWith('.csv') || f.type === 'text/csv');
    const jsonFiles = files.filter((f) => f.name.endsWith('.json') || f.type === 'application/json');
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));

    if (csvFiles.length > 0) {
      const text = await fileToText(csvFiles[0]);
      const parsed = parseCSV(text);
      if (parsed) {
        setCsvContext({ name: csvFiles[0].name, ...parsed });
        const raw = parseCsvToRows(text);
        const { rows, headers } = enrichWithEngagement(raw.rows, raw.headers);
        setSessionCsvHeaders(headers);
        setSessionCsvRows(rows);
        setCsvDataSummary(computeDatasetSummary(rows, headers));
        setSessionSlimCsv(buildSlimCsv(rows, headers));
      }
    }
    if (jsonFiles.length > 0) {
      try {
        const file = jsonFiles[0];
        const text = await fileToText(file);
        const data = JSON.parse(text);
        setSessionJsonContext({ name: file.name, data });
      } catch (_) {
        console.warn('Invalid JSON file');
      }
    }
    if (imageFiles.length > 0) {
      const newImages = await Promise.all(
        imageFiles.map(async (f) => ({
          data: await fileToBase64(f),
          mimeType: f.type,
          name: f.name,
        }))
      );
      setImages((prev) => [...prev, ...newImages]);
    }
  };

  // ── Stop generation ─────────────────────────────────────────────────────────

  const handlePaste = async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageItems = items.filter((item) => item.type.startsWith('image/'));
    if (!imageItems.length) return;
    e.preventDefault();
    const newImages = await Promise.all(
      imageItems.map(
        (item) =>
          new Promise((resolve) => {
            const file = item.getAsFile();
            if (!file) return resolve(null);
            const reader = new FileReader();
            reader.onload = () =>
              resolve({ data: reader.result.split(',')[1], mimeType: file.type, name: 'pasted-image' });
            reader.readAsDataURL(file);
          })
      )
    );
    setImages((prev) => [...prev, ...newImages.filter(Boolean)]);
  };

  const handleStop = () => {
    abortRef.current = true;
  };

  // ── Generate image ─────────────────────────────────────────────────────────

  const handleGenerateImage = async () => {
    const prompt = imageGenPrompt.trim();
    if (!prompt || imageGenLoading || !activeSessionId) return;
    let sessionId = activeSessionId;
    if (sessionId === 'new') {
      const title = chatTitle();
      const { id } = await createSession(username, 'lisa', title);
      sessionId = id;
      justCreatedSessionRef.current = true;
      setActiveSessionId(id);
      setSessions((prev) => [{ id, agent: 'lisa', title, createdAt: new Date().toISOString(), messageCount: 0 }, ...prev]);
    }
    setImageGenLoading(true);
    try {
      const result = await generateImage(
        prompt,
        imageGenAnchor?.data || null,
        imageGenAnchor?.mimeType || null
      );
      const userContent = imageGenAnchor
        ? `Generate image: ${prompt} (with reference image)`
        : `Generate image: ${prompt}`;
      const userMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: userContent,
        timestamp: new Date().toISOString(),
        csvName: null,
        jsonName: null,
      };
      const modelMsg = {
        id: `a-${Date.now()}`,
        role: 'model',
        content: result.text || 'Here’s your generated image.',
        timestamp: new Date().toISOString(),
        images: [{ data: result.imageBase64, mimeType: result.mimeType || 'image/png' }],
      };
      setMessages((m) => [...m, userMsg, modelMsg]);
      await saveMessage(sessionId, 'user', userContent);
      await saveMessage(
        sessionId,
        'model',
        result.text || 'Here’s your generated image.',
        [{ data: result.imageBase64, mimeType: result.mimeType || 'image/png' }]
      );
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, messageCount: s.messageCount + 2 } : s))
      );
      setImageGenPrompt('');
      setShowImageGenPanel(false);
      setImageGenAnchor(null);
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    } catch (err) {
      console.error(err);
      const errMsg = {
        id: `a-${Date.now()}`,
        role: 'model',
        content: `Image generation failed: ${err.message}`,
        timestamp: new Date().toISOString(),
      };
      setMessages((m) => [...m, errMsg]);
    } finally {
      setImageGenLoading(false);
    }
  };

  const handleDownloadMetricVsTimeCsv = (chartData, metric) => {
    if (!chartData?.length) return;
    const headers = ['date', metric];
    const rows = chartData.map((d) => [d.date, d[metric]].join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `metric-vs-time-${metric}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadImage = (data, mimeType, filename = 'generated-image.png') => {
    const ext = (mimeType || '').includes('jpeg') || (mimeType || '').includes('jpg') ? 'jpg' : 'png';
    const blob = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mimeType || 'image/png' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.replace(/\.(png|jpg|jpeg)$/i, '') + '.' + ext;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── Send message ────────────────────────────────────────────────────────────

  const handleSend = async (overrideMessage) => {
    const text = (typeof overrideMessage === 'string' ? overrideMessage : input.trim()).trim();
    if ((!text && !images.length && !csvContext && !sessionJsonContext) || streaming || !activeSessionId) return;

    // Lazily create the session in DB on the very first message
    let sessionId = activeSessionId;
    if (sessionId === 'new') {
      const title = chatTitle();
      const { id } = await createSession(username, 'lisa', title);
      sessionId = id;
      justCreatedSessionRef.current = true; // tell useEffect to skip the reload
      setActiveSessionId(id);
      setSessions((prev) => [{ id, agent: 'lisa', title, createdAt: new Date().toISOString(), messageCount: 0 }, ...prev]);
    }

    // ── Routing intent (computed first so we know whether Python/base64 is needed) ──
    // PYTHON_ONLY = things the client tools genuinely cannot produce
    const PYTHON_ONLY_KEYWORDS = /\b(regression|scatter|histogram|seaborn|matplotlib|numpy|time.?series|heatmap|box.?plot|violin|distribut|linear.?model|logistic|forecast|trend.?line)\b/i;
    const wantPythonOnly = PYTHON_ONLY_KEYWORDS.test(text);
    const wantCode = CODE_KEYWORDS.test(text) && !sessionCsvRows;
    const capturedCsv = csvContext;
    const hasCsvInSession = !!sessionCsvRows || !!capturedCsv;
    // Base64 is only worth sending when Gemini will actually run Python
    const needsBase64 = !!capturedCsv && wantPythonOnly;
    // Mode selection:
    //   useTools        — CSV loaded + no Python needed → client-side JS tools (free, fast)
    //   useCodeExecution — Python explicitly needed (regression, histogram, etc.)
    //   else            — Google Search streaming (also used for "tell me about this file")
    const useTools = !!sessionCsvRows && !wantPythonOnly && !wantCode && !capturedCsv;
    const usePlotTool =
      !!sessionJsonContext?.data?.videos?.length && !wantPythonOnly && !wantCode && !capturedCsv && !sessionCsvRows;
    const useCodeExecution = wantPythonOnly || wantCode;

    // ── Build prompt ─────────────────────────────────────────────────────────
    // sessionSummary: auto-computed column stats, included with every message
    const sessionSummary = csvDataSummary || '';
    // slimCsv: key columns only (text, type, metrics, engagement) as plain readable CSV
    // ~6-10k tokens — Gemini reads it directly so it can answer from context or call tools
    const slimCsvBlock = sessionSlimCsv
      ? `\n\nFull dataset (key columns):\n\`\`\`csv\n${sessionSlimCsv}\n\`\`\``
      : '';

    const csvPrefix = capturedCsv
      ? needsBase64
        // Python path: send base64 so Gemini can load it with pandas
        ? `[CSV File: "${capturedCsv.name}" | ${capturedCsv.rowCount} rows | Columns: ${capturedCsv.headers.join(', ')}]

${sessionSummary}${slimCsvBlock}

IMPORTANT — to load the full data in Python use this exact pattern:
\`\`\`python
import pandas as pd, io, base64
df = pd.read_csv(io.BytesIO(base64.b64decode("${capturedCsv.base64}")))
\`\`\`

---

`
        // Standard path: plain CSV text — no encoding needed
        : `[CSV File: "${capturedCsv.name}" | ${capturedCsv.rowCount} rows | Columns: ${capturedCsv.headers.join(', ')}]

${sessionSummary}${slimCsvBlock}

---

`
      : sessionSummary
      ? `[CSV columns: ${sessionCsvHeaders?.join(', ')}]\n\n${sessionSummary}\n\n---\n\n`
      : '';

    // JSON context: structure + full (truncated) JSON so the AI can analyze or run code on it
    const jsonPrefix = sessionJsonContext
      ? (() => {
          const sum = jsonSummary(sessionJsonContext.data);
          const body = stringifyJsonForPrompt(sessionJsonContext.data);
          return `[JSON File: "${sessionJsonContext.name}" | ${sum.structure}]

The following JSON is loaded into this conversation. You can summarize it, answer questions about it, or write Python code to analyze it (use the \`data\` variable below).

\`\`\`json
${body}
\`\`\`

For code execution, the user's JSON is available; you may embed a parsed version in your code or instruct using the structure above.

---

`;
        })()
      : '';

    // userContent  — displayed in bubble and stored in MongoDB (never contains base64)
    // promptForGemini — sent to the Gemini API (may contain the full prefix)
    const userContent =
      text ||
      (images.length ? '(Image)' : csvContext ? '(CSV attached)' : sessionJsonContext ? '(JSON attached)' : '');
    const defaultPrompt = images.length
      ? 'What do you see in this image?'
      : csvContext
        ? 'Please analyze this CSV data.'
        : sessionJsonContext
          ? 'Please summarize or analyze this JSON data.'
          : '';
    const promptForGemini = csvPrefix + jsonPrefix + (text || defaultPrompt);

    const userMsg = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: userContent,
      timestamp: new Date().toISOString(),
      images: [...images],
      csvName: capturedCsv?.name || null,
      jsonName: sessionJsonContext?.name || null,
    };

    setMessages((m) => [...m, userMsg]);
    if (typeof overrideMessage !== 'string') setInput('');
    const capturedImages = [...images];
    setImages([]);
    setCsvContext(null);
    setStreaming(true);

    // Store display text only — base64 is never persisted
    await saveMessage(sessionId, 'user', userContent, capturedImages.length ? capturedImages : null);

    const imageParts = capturedImages.map((img) => ({ mimeType: img.mimeType, data: img.data }));

    // History: plain display text only — session summary handles CSV context on every message
    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'model')
      .map((m) => ({ role: m.role, content: m.content || messageText(m) }));

    const assistantId = `a-${Date.now()}`;
    setMessages((m) => [
      ...m,
      { id: assistantId, role: 'model', content: '', timestamp: new Date().toISOString() },
    ]);

    abortRef.current = false;

    let fullContent = '';
    let groundingData = null;
    let structuredParts = null;
    let toolCharts = [];
    let toolCalls = [];

    try {
      if (useTools) {
        // ── Function-calling path: Gemini picks tool + args, JS executes ──────
        console.log('[Chat] useTools=true | rows:', sessionCsvRows.length, '| headers:', sessionCsvHeaders);
        const { text: answer, charts: returnedCharts, toolCalls: returnedCalls } = await chatWithCsvTools(
          history,
          promptForGemini,
          sessionCsvHeaders,
          (toolName, args) => executeTool(toolName, args, sessionCsvRows),
          displayName
        );
        fullContent = answer;
        toolCharts = returnedCharts || [];
        toolCalls = returnedCalls || [];
        setMessages((m) =>
          m.map((msg) =>
            msg.id === assistantId
              ? {
                  ...msg,
                  content: fullContent,
                  charts: toolCharts.length ? toolCharts : undefined,
                  toolCalls: toolCalls.length ? toolCalls : undefined,
                }
              : msg
          )
        );
      } else if (usePlotTool) {
        // ── Plot metric vs time for channel videos (JSON) ──────────────────────
        const videos = sessionJsonContext.data.videos;
        const { text: answer, charts: returnedCharts, toolCalls: returnedCalls } = await chatWithPlotTool(
          history,
          promptForGemini,
          (toolName, args) => {
            if (toolName === 'play_video') return executePlayVideo(videos, args);
            if (toolName === 'compute_stats_json') return executeComputeStatsJson(videos, args);
            return executePlotMetricVsTime(videos, args);
          },
          displayName
        );
        fullContent = answer;
        toolCharts = returnedCharts || [];
        toolCalls = returnedCalls || [];
        setMessages((m) =>
          m.map((msg) =>
            msg.id === assistantId
              ? {
                  ...msg,
                  content: fullContent,
                  charts: toolCharts.length ? toolCharts : undefined,
                  toolCalls: toolCalls.length ? toolCalls : undefined,
                }
              : msg
          )
        );
      } else {
        // ── Streaming path: code execution or search ─────────────────────────
        for await (const chunk of streamChat(history, promptForGemini, imageParts, useCodeExecution, displayName)) {
          if (abortRef.current) break;
          if (chunk.type === 'text') {
            fullContent += chunk.text;
            setMessages((m) =>
              m.map((msg) => (msg.id === assistantId ? { ...msg, content: fullContent } : msg))
            );
          } else if (chunk.type === 'fullResponse') {
            structuredParts = chunk.parts;
            setMessages((m) =>
              m.map((msg) =>
                msg.id === assistantId ? { ...msg, content: '', parts: structuredParts } : msg
              )
            );
          } else if (chunk.type === 'grounding') {
            groundingData = chunk.data;
          }
        }
      }
    } catch (err) {
      const errText = `Error: ${err.message}`;
      setMessages((m) =>
        m.map((msg) => (msg.id === assistantId ? { ...msg, content: errText } : msg))
      );
      fullContent = errText;
    }

    if (groundingData) {
      setMessages((m) =>
        m.map((msg) => (msg.id === assistantId ? { ...msg, grounding: groundingData } : msg))
      );
    }

    // Save plain text + any tool charts to DB
    const savedContent = structuredParts
      ? structuredParts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
      : fullContent;
    await saveMessage(
      sessionId,
      'model',
      savedContent,
      null,
      toolCharts.length ? toolCharts : null,
      toolCalls.length ? toolCalls : null
    );

    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, messageCount: s.messageCount + 2 } : s))
    );

    setStreaming(false);
    inputRef.current?.focus();
  };

  const removeImage = (i) => setImages((prev) => prev.filter((_, idx) => idx !== i));

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  const formatDate = (dateStr) => {
    const d = new Date(dateStr);
    const diffDays = Math.floor((Date.now() - d) / 86400000);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (diffDays === 0) return `Today · ${time}`;
    if (diffDays === 1) return `Yesterday · ${time}`;
    return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${time}`;
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="chat-layout">
      {/* ── Sidebar ──────────────────────────────── */}
      <aside className="chat-sidebar">
        <div className="sidebar-top">
          <h1 className="sidebar-title">Chat</h1>
          <button className="new-chat-btn" onClick={handleNewChat}>
            + New Chat
          </button>
        </div>

        <div className="sidebar-sessions">
          {sessions.map((session) => (
            <div
              key={session.id}
              className={`sidebar-session${session.id === activeSessionId ? ' active' : ''}`}
              onClick={() => handleSelectSession(session.id)}
            >
              <div className="sidebar-session-info">
                <span className="sidebar-session-title">{session.title}</span>
                <span className="sidebar-session-date">{formatDate(session.createdAt)}</span>
              </div>
              <div
                className="sidebar-session-menu"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenuId(openMenuId === session.id ? null : session.id);
                }}
              >
                <span className="three-dots">⋮</span>
                {openMenuId === session.id && (
                  <div className="session-dropdown">
                    <button
                      className="session-delete-btn"
                      onClick={(e) => handleDeleteSession(session.id, e)}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <span className="sidebar-username">{username}</span>
          <button onClick={onLogout} className="sidebar-logout">
            Log out
          </button>
        </div>
      </aside>

      {/* ── Main chat area ───────────────────────── */}
      <div className="chat-main">
        <>
        <header className="chat-header">
          <h2 className="chat-header-title">{activeSession?.title ?? 'New Chat'}</h2>
        </header>

        <div
          className={`chat-messages${dragOver ? ' drag-over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          {messages.map((m) => (
            <div key={m.id} className={`chat-msg ${m.role}`}>
              <div className="chat-msg-meta">
                <span className="chat-msg-role">{m.role === 'user' ? username : 'Lisa'}</span>
                <span className="chat-msg-time">
                  {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              {/* CSV / JSON badge on user messages */}
              {(m.csvName || m.jsonName) && (
                <div className="msg-csv-badge">
                  {m.csvName ? '📄 ' + m.csvName : '📋 ' + m.jsonName}
                </div>
              )}

              {/* Image attachments (user) or generated images (model: click to enlarge, download) */}
              {m.images?.length > 0 && (
                <div className={`chat-msg-images ${m.role === 'model' ? 'chat-msg-generated-images' : ''}`}>
                  {m.images.map((img, i) => (
                    m.role === 'model' ? (
                      <div key={i} className="generated-image-wrap">
                        <img
                          src={`data:${img.mimeType || 'image/png'};base64,${img.data}`}
                          alt="Generated"
                          className="chat-msg-generated-thumb"
                          onClick={() => setLightboxImage({ data: img.data, mimeType: img.mimeType })}
                        />
                        <button
                          type="button"
                          className="generated-image-download"
                          onClick={(e) => { e.stopPropagation(); handleDownloadImage(img.data, img.mimeType); }}
                        >
                          Download
                        </button>
                      </div>
                    ) : (
                      <img key={i} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="chat-msg-thumb" />
                    )
                  ))}
                </div>
              )}

              {/* Message body */}
              <div className="chat-msg-content">
                {m.role === 'model' ? (
                  m.parts ? (
                    <StructuredParts parts={m.parts} />
                  ) : m.content ? (
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                  ) : (
                    <span className="thinking-dots">
                      <span /><span /><span />
                    </span>
                  )
                ) : (
                  m.content
                )}
              </div>

              {/* Tool calls log */}
              {m.toolCalls?.length > 0 && (
                <details className="tool-calls-details">
                  <summary className="tool-calls-summary">
                    🔧 {m.toolCalls.length} tool{m.toolCalls.length > 1 ? 's' : ''} used
                  </summary>
                  <div className="tool-calls-list">
                    {m.toolCalls.map((tc, i) => (
                      <div key={i} className="tool-call-item">
                        <span className="tool-call-name">{tc.name}</span>
                        <span className="tool-call-args">{JSON.stringify(tc.args)}</span>
                        {tc.result && !tc.result._chartType && (
                          <span className="tool-call-result">
                            → {JSON.stringify(tc.result).slice(0, 200)}
                            {JSON.stringify(tc.result).length > 200 ? '…' : ''}
                          </span>
                        )}
                        {tc.result?._chartType && (
                          <span className="tool-call-result">→ rendered chart</span>
                        )}
                        {tc.result?._playVideo && (
                          <span className="tool-call-result">→ video card</span>
                        )}
                        {tc.result?._statsJson && (
                          <span className="tool-call-result">→ stats</span>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* Stats cards from compute_stats_json tool */}
              {m.toolCalls
                ?.filter((tc) => tc.result?._statsJson && tc.result?.stats)
                .map((tc, i) => (
                  <div key={`stats-${i}`} className="chat-stats-card">
                    <div className="chat-stats-card-header">{tc.result.field}</div>
                    <dl className="chat-stats-card-body">
                      <dt>mean</dt><dd>{formatStatNumber(tc.result.stats.mean)}</dd>
                      <dt>median</dt><dd>{formatStatNumber(tc.result.stats.median)}</dd>
                      <dt>std</dt><dd>{formatStatNumber(tc.result.stats.std)}</dd>
                      <dt>min</dt><dd>{formatStatNumber(tc.result.stats.min)}</dd>
                      <dt>max</dt><dd>{formatStatNumber(tc.result.stats.max)}</dd>
                    </dl>
                    <div className="chat-stats-card-meta">n = {tc.result.count}</div>
                  </div>
                ))}

              {/* Video cards from play_video tool */}
              {m.toolCalls
                ?.filter((tc) => tc.result?._playVideo && tc.result?.video)
                .map((tc, i) => (
                  <VideoCard key={`play-${i}`} video={tc.result.video} />
                ))}

              {/* Charts from tool calls (engagement, metric_vs_time) */}
              {m.charts?.map((chart, ci) =>
                chart._chartType === 'engagement' ? (
                  <EngagementChart
                    key={ci}
                    data={chart.data}
                    metricColumn={chart.metricColumn}
                  />
                ) : chart._chartType === 'metric_vs_time' ? (
                  <MetricVsTimeChart
                    key={ci}
                    data={chart.data}
                    metric={chart.metric}
                    timeField={chart.timeField}
                    onExpand={() => setLightboxChart({ data: chart.data, metric: chart.metric, timeField: chart.timeField })}
                  />
                ) : null
              )}

              {/* Search sources */}
              {m.grounding?.groundingChunks?.length > 0 && (
                <div className="chat-msg-sources">
                  <span className="sources-label">Sources</span>
                  <div className="sources-list">
                    {m.grounding.groundingChunks.map((chunk, i) =>
                      chunk.web ? (
                        <a key={i} href={chunk.web.uri} target="_blank" rel="noreferrer" className="source-link">
                          {chunk.web.title || chunk.web.uri}
                        </a>
                      ) : null
                    )}
                  </div>
                  {m.grounding.webSearchQueries?.length > 0 && (
                    <div className="sources-queries">
                      Searched: {m.grounding.webSearchQueries.join(' · ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        {dragOver && <div className="chat-drop-overlay">Drop CSV, JSON, or images here</div>}

        {/* ── Lightbox for generated images ── */}
        {lightboxImage && (
          <div
            className="chat-lightbox-overlay"
            onClick={() => setLightboxImage(null)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Escape' && setLightboxImage(null)}
            aria-label="Close"
          >
            <img
              src={`data:${lightboxImage.mimeType || 'image/png'};base64,${lightboxImage.data}`}
              alt="Enlarged"
              className="chat-lightbox-img"
              onClick={(e) => e.stopPropagation()}
            />
            <button
              type="button"
              className="chat-lightbox-close"
              onClick={() => setLightboxImage(null)}
            >
              ×
            </button>
          </div>
        )}

        {lightboxChart && (
          <div
            className="chat-lightbox-overlay"
            onClick={() => setLightboxChart(null)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Escape' && setLightboxChart(null)}
            aria-label="Close"
          >
            <div className="chat-lightbox-chart" onClick={(e) => e.stopPropagation()}>
              <MetricVsTimeChart
                data={lightboxChart.data}
                metric={lightboxChart.metric}
                timeField={lightboxChart.timeField}
                enlarged
              />
              <button
                type="button"
                className="metric-vs-time-download-btn"
                onClick={() => handleDownloadMetricVsTimeCsv(lightboxChart.data, lightboxChart.metric)}
              >
                Download CSV
              </button>
            </div>
            <button
              type="button"
              className="chat-lightbox-close"
              onClick={() => setLightboxChart(null)}
            >
              ×
            </button>
          </div>
        )}

        {/* ── Generate image panel ── */}
        {showImageGenPanel && (
          <div className="image-gen-panel">
            <div className="image-gen-panel-header">
              <span>Generate image</span>
              <button type="button" className="image-gen-panel-close" onClick={() => setShowImageGenPanel(false)}>×</button>
            </div>
            <p className="image-gen-panel-desc">Text prompt and optional reference image (drag or paste).</p>
            <input
              type="text"
              className="image-gen-prompt-input"
              placeholder="Describe the image you want…"
              value={imageGenPrompt}
              onChange={(e) => setImageGenPrompt(e.target.value)}
              disabled={imageGenLoading}
            />
            <div
              className="image-gen-anchor-zone"
              onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('drag-over'); }}
              onDragLeave={(e) => { e.currentTarget.classList.remove('drag-over'); }}
              onDrop={async (e) => {
                e.preventDefault();
                e.currentTarget.classList.remove('drag-over');
                const file = e.dataTransfer.files[0];
                if (file && file.type.startsWith('image/')) {
                  const reader = new FileReader();
                  reader.onload = () => {
                    const b64 = reader.result.split(',')[1];
                    setImageGenAnchor({ data: b64, mimeType: file.type });
                  };
                  reader.readAsDataURL(file);
                }
              }}
            >
              {imageGenAnchor ? (
                <div className="image-gen-anchor-preview">
                  <img src={`data:${imageGenAnchor.mimeType};base64,${imageGenAnchor.data}`} alt="Reference" />
                  <button type="button" onClick={() => setImageGenAnchor(null)}>Remove</button>
                </div>
              ) : (
                <span>Anchor image (optional) — drag here</span>
              )}
            </div>
            <button
              type="button"
              className="image-gen-submit"
              onClick={handleGenerateImage}
              disabled={!imageGenPrompt.trim() || imageGenLoading}
            >
              {imageGenLoading ? 'Generating…' : 'Generate image'}
            </button>
          </div>
        )}

        {/* ── Plot metric vs time panel ── */}
        {showPlotPanel && (
          <div className="plot-tool-panel">
            <div className="plot-tool-panel-header">
              <span>Plot metric vs time</span>
              <button type="button" className="plot-tool-panel-close" onClick={() => setShowPlotPanel(false)}>×</button>
            </div>
            <p className="plot-tool-panel-desc">Choose a metric to plot for your channel videos.</p>
            <div className="plot-tool-metrics">
              {[
                { key: 'viewCount', label: 'Views' },
                { key: 'likeCount', label: 'Likes' },
                { key: 'commentCount', label: 'Comments' },
                { key: 'duration', label: 'Duration' },
              ].map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className="plot-tool-metric-btn"
                  onClick={() => {
                    handleSend(`Plot ${key} vs time`);
                    setShowPlotPanel(false);
                  }}
                  disabled={streaming}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Play video panel ── */}
        {showPlayVideoPanel && (
          <div className="plot-tool-panel play-video-panel">
            <div className="plot-tool-panel-header">
              <span>Play video</span>
              <button type="button" className="plot-tool-panel-close" onClick={() => setShowPlayVideoPanel(false)}>×</button>
            </div>
            <p className="plot-tool-panel-desc">Play a video from your loaded channel data.</p>
            <div className="plot-tool-metrics">
              <button
                type="button"
                className="plot-tool-metric-btn"
                onClick={() => { handleSend('Play the first video'); setShowPlayVideoPanel(false); }}
                disabled={streaming}
              >
                Play first video
              </button>
              <button
                type="button"
                className="plot-tool-metric-btn"
                onClick={() => { handleSend('Play the most viewed video'); setShowPlayVideoPanel(false); }}
                disabled={streaming}
              >
                Play most viewed
              </button>
            </div>
            <div className="play-video-by-title">
              <input
                type="text"
                className="play-video-title-input"
                placeholder="e.g. asbestos"
                value={playVideoTitleQuery}
                onChange={(e) => setPlayVideoTitleQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && playVideoTitleQuery.trim() && (handleSend(`Play the ${playVideoTitleQuery.trim()} video`), setShowPlayVideoPanel(false), setPlayVideoTitleQuery(''))}
                disabled={streaming}
              />
              <button
                type="button"
                className="plot-tool-metric-btn"
                onClick={() => {
                  if (playVideoTitleQuery.trim()) {
                    handleSend(`Play the ${playVideoTitleQuery.trim()} video`);
                    setShowPlayVideoPanel(false);
                    setPlayVideoTitleQuery('');
                  }
                }}
                disabled={streaming || !playVideoTitleQuery.trim()}
              >
                Play by title
              </button>
            </div>
          </div>
        )}

        {/* ── Stats (compute_stats_json) panel ── */}
        {showStatsPanel && (
          <div className="plot-tool-panel stats-tool-panel">
            <div className="plot-tool-panel-header">
              <span>Stats for numeric field</span>
              <button type="button" className="plot-tool-panel-close" onClick={() => setShowStatsPanel(false)}>×</button>
            </div>
            <p className="plot-tool-panel-desc">Get mean, median, std, min, max for a metric.</p>
            <div className="plot-tool-metrics">
              {[
                { key: 'viewCount', label: 'Views' },
                { key: 'likeCount', label: 'Likes' },
                { key: 'commentCount', label: 'Comments' },
                { key: 'duration', label: 'Duration' },
              ].map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className="plot-tool-metric-btn"
                  onClick={() => {
                    handleSend(`Compute stats for ${key}`);
                    setShowStatsPanel(false);
                  }}
                  disabled={streaming}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Input area ── */}
        <div className="chat-input-area">
          {/* CSV chip */}
          {csvContext && (
            <div className="csv-chip">
              <span className="csv-chip-icon">📄</span>
              <span className="csv-chip-name">{csvContext.name}</span>
              <span className="csv-chip-meta">
                {csvContext.rowCount} rows · {csvContext.headers.length} cols
              </span>
              <button className="csv-chip-remove" onClick={() => setCsvContext(null)} aria-label="Remove CSV">×</button>
            </div>
          )}

          {/* JSON chip */}
          {sessionJsonContext && (
            <div className="csv-chip json-chip">
              <span className="csv-chip-icon">📋</span>
              <span className="csv-chip-name">{sessionJsonContext.name}</span>
              <span className="csv-chip-meta">{jsonSummary(sessionJsonContext.data).structure}</span>
              <button className="csv-chip-remove" onClick={() => setSessionJsonContext(null)} aria-label="Remove JSON">×</button>
            </div>
          )}

          {/* Image previews */}
          {images.length > 0 && (
            <div className="chat-image-previews">
              {images.map((img, i) => (
                <div key={i} className="chat-img-preview">
                  <img src={`data:${img.mimeType};base64,${img.data}`} alt="" />
                  <button type="button" onClick={() => removeImage(i)} aria-label="Remove">×</button>
                </div>
              ))}
            </div>
          )}

          {/* Hidden file picker */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.csv,text/csv,.json,application/json"
            multiple
            style={{ display: 'none' }}
            onChange={handleFileSelect}
          />

          <div className="chat-input-row">
            <button
              type="button"
              className="attach-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={streaming}
              title="Attach image, CSV, or JSON"
            >
              📎
            </button>
            <button
              type="button"
              className="attach-btn image-gen-trigger"
              onClick={() => { setShowPlotPanel(false); setShowPlayVideoPanel(false); setShowStatsPanel(false); setShowImageGenPanel((v) => !v); }}
              disabled={streaming}
              title="Generate image from prompt"
            >
              🖼️
            </button>
            <button
              type="button"
              className="attach-btn plot-tool-trigger"
              onClick={() => { setShowImageGenPanel(false); setShowPlayVideoPanel(false); setShowStatsPanel(false); setShowPlotPanel((v) => !v); }}
              disabled={streaming || !sessionJsonContext?.data?.videos?.length}
              title="Plot metric vs time (requires channel JSON)"
            >
              📊
            </button>
            <button
              type="button"
              className="attach-btn play-video-trigger"
              onClick={() => { setShowImageGenPanel(false); setShowPlotPanel(false); setShowStatsPanel(false); setShowPlayVideoPanel((v) => !v); }}
              disabled={streaming || !sessionJsonContext?.data?.videos?.length}
              title="Play a video from channel (requires channel JSON)"
            >
              ▶️
            </button>
            <button
              type="button"
              className="attach-btn stats-tool-trigger"
              onClick={() => { setShowImageGenPanel(false); setShowPlotPanel(false); setShowPlayVideoPanel(false); setShowStatsPanel((v) => !v); }}
              disabled={streaming || !sessionJsonContext?.data?.videos?.length}
              title="Stats for a numeric field (requires channel JSON)"
            >
              📈
            </button>
            <input
              ref={inputRef}
              type="text"
              placeholder="Ask a question, request analysis, or write & run code…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && handleSend()}
              onPaste={handlePaste}
              disabled={streaming}
            />
            {streaming ? (
              <button onClick={handleStop} className="stop-btn">
                ■ Stop
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!input.trim() && !images.length && !csvContext && !sessionJsonContext}
              >
                Send
              </button>
            )}
          </div>
        </div>
        </>
      </div>
    </div>
  );
}
