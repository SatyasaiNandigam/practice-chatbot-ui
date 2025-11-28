import React, { useEffect, useRef, useState } from "react";
import { Send, Plus, MessageSquare, Loader2, CheckCircle2 } from "lucide-react";
import axios from "axios";

const API_BASE_URL = "http://127.0.0.1:8080";

export default function ChatbotApp() {
  const [threads, setThreads] = useState([]);
  const [currentThreadId, setCurrentThreadId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState("");

  const [isLoading, setIsLoading] = useState(false);
  const [currentTool, setCurrentTool] = useState(null); // { name, state }

  const [streamingMessage, setStreamingMessage] = useState("");
  const streamingRef = useRef("");
  streamingRef.current = streamingMessage;

  const abortCtrlRef = useRef(null);
  const activeStreamId = useRef(0);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    loadThreads();
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streamingMessage, currentTool]);

  // --- load threads & conversation (GET endpoints) ---
  const loadThreads = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/threads`);
      const threadList = (res.data?.threads || []).slice().reverse();
      setThreads(threadList);
      if (!currentThreadId && threadList.length > 0) switchThread(threadList[0]);
    } catch (err) {
      console.error("loadThreads error", err);
    }
  };

  const loadConversation = async (threadId) => {
    try {
      const res = await axios.get(`${API_BASE_URL}/conversations/${threadId}`);
      const conversationMessages = res.data?.messages || [];
      const normalized = conversationMessages.map((m, i) => {
        const roleRaw = (m.role || "").toString().toLowerCase();
        const role =
          roleRaw === "human" || roleRaw === "humanmessage"
            ? "user"
            : roleRaw === "ai" || roleRaw === "aimessage"
            ? "assistant"
            : roleRaw === "tool" || roleRaw === "toolmessage"
            ? "tool"
            : m.role;
        return {
          id: m.id ?? `${threadId}-${i}`,
          role,
          content: m.content ?? "",
          tool_calls: m.tool_calls ?? undefined,
          name: m.name ?? undefined,
        };
      });
      setMessages(normalized.filter(Boolean));
    } catch (err) {
      console.error("loadConversation error", err);
      setMessages([]);
    }
  };

  const generateThreadId = () =>
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });

  const createNewChat = () => {
    finalizeActiveStreamAndAbort();
    const id = generateThreadId();
    setCurrentThreadId(id);
    setMessages([]);
    setStreamingMessage("");
    setCurrentTool(null);
    setIsLoading(false);
    setInputValue("");
    setThreads((prev) => (prev.includes(id) ? prev : [id, ...prev]));
  };

  const switchThread = (threadId) => {
    finalizeActiveStreamAndAbort();
    setCurrentThreadId(threadId);
    setStreamingMessage("");
    setCurrentTool(null);
    setIsLoading(false);
    loadConversation(threadId);
  };

  // finalize local stream into messages (no backend save here - /chat handles persistence)
  const finalizeActiveStreamAndAbort = async () => {
    if (abortCtrlRef.current) {
      try {
        abortCtrlRef.current.abort();
      } catch (e) {}
      abortCtrlRef.current = null;
    }

    const text = (streamingRef.current || "").trim();
    if (text.length > 0) {
      const localMsg = { id: `a-${Date.now()}`, role: "assistant", content: text };
      setMessages((prev) => [...prev, localMsg]);
      setStreamingMessage("");
    }
  };

  // Start SSE stream using fetch(); backend /chat saves messages and streams assistant content.
  const startSseStream = async (threadId, userContent) => {
    const myId = ++activeStreamId.current;

    // abort previous
    if (abortCtrlRef.current) {
      try {
        abortCtrlRef.current.abort();
      } catch (e) {}
    }

    const controller = new AbortController();
    abortCtrlRef.current = controller;

    setIsLoading(true);
    setCurrentTool(null);
    setStreamingMessage("");

    try {
      const response = await fetch(`${API_BASE_URL}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ message: userContent, thread_id: threadId }),
        signal: controller.signal,
      });

      if (!response.ok) throw new Error(`Network error: ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        if (controller.signal.aborted) break;
        const { done, value } = await reader.read();
        if (done) {
          if (myId === activeStreamId.current) {
            const finalText = (streamingRef.current || "").trim();
            if (finalText.length > 0) {
              setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", content: finalText }]);
              setStreamingMessage("");
            }
            setCurrentTool((prev) => (prev ? { ...prev, state: "complete" } : prev));
            setIsLoading(false);
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;

          const isData = line.startsWith("data:");
          const payload = isData ? line.replace(/^data:\s*/, "") : line;
          if (!payload || payload === "[DONE]") continue;

          let parsed = null;
          try {
            parsed = JSON.parse(payload);
          } catch (e) {
            // append raw text if not JSON
            setStreamingMessage((prev) => prev + payload + "\n");
            continue;
          }

          // handle SSE JSON shapes
          if (parsed.role === "ai" || parsed.role === "assistant") {
            if (parsed.tool_calls && parsed.tool_calls.length > 0) {
              const toolName = parsed.tool_calls[0].name || "tool";
              setCurrentTool({ name: toolName, state: "running" });
              setIsLoading(true);
              if (parsed.content) setStreamingMessage((prev) => prev + parsed.content);
            } else {
              if (parsed.content) setStreamingMessage((prev) => prev + parsed.content);
            }
          } else if (parsed.role === "tool") {
            if (parsed.content) setStreamingMessage((prev) => prev + parsed.content);
            setCurrentTool((prev) => (prev ? { ...prev, state: "complete" } : prev));
            setIsLoading(false);
          } else {
            if (parsed.content) setStreamingMessage((prev) => prev + parsed.content);
          }
        }
      }
    } catch (err) {
      if (err.name === "AbortError") {
        console.log("SSE aborted");
      } else {
        console.error("SSE error:", err);
        setMessages((prev) => [...prev, { id: `err-${Date.now()}`, role: "assistant", content: "An error occurred while streaming response." }]);
      }
      setIsLoading(false);
      setCurrentTool(null);
    }
  };

  // handle send (calls /chat via startSseStream)
  const handleSendMessage = async () => {
    const trimmed = inputValue.trim();
    if (!trimmed) return;

    if (isLoading) {
      await finalizeActiveStreamAndAbort();
    }

    setInputValue("");
    const userMsg = { id: `u-${Date.now()}`, role: "user", content: trimmed };
    setMessages((prev) => [...prev, userMsg]);

    let threadToUse = currentThreadId;
    if (!threadToUse) {
      threadToUse = generateThreadId();
      setCurrentThreadId(threadToUse);
      setThreads((prev) => [threadToUse, ...prev]);
    }

    // IMPORTANT: /chat handles persistence for both user + assistant, so we just call it
    startSseStream(threadToUse, trimmed);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const shouldRenderMessage = (msg) => {
    if (!msg) return false;
    if (msg.role === "tool") return false; // hide tool messages per your choice
    return true;
  };

  return (
    <div className="flex h-screen bg-gray-900">
      <div className="w-72 bg-gray-950 border-r border-gray-800 flex flex-col">
        <div className="p-4 border-b border-gray-800">
          <h1 className="text-xl font-bold text-gray-100 mb-4">AI Chatbot</h1>
          <button onClick={createNewChat} className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700">
            <Plus size={18} /> New Chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          <h2 className="text-sm font-semibold text-gray-400 px-2 mb-2">Conversations</h2>
          {threads.map((t) => (
            <button key={t} onClick={() => switchThread(t)} className={`w-full text-left px-3 py-2 rounded-lg mb-1 flex items-center gap-2 ${currentThreadId === t ? "bg-blue-600 text-white" : "text-gray-300 hover:bg-gray-800"}`}>
              <MessageSquare size={16} />
              <span className="text-xs truncate">{t}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 flex flex-col bg-gray-900">
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {messages.filter(shouldRenderMessage).map((m, i) => (
            <div key={m.id ?? i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className="flex flex-col max-w-2xl space-y-1">
                {m.content && (
                  <div className={`max-w-2xl px-4 py-3 rounded-lg ${m.role === "user" ? "bg-blue-600 text-white" : "bg-gray-800 text-gray-100 border border-gray-700"}`}>
                    {m.content}
                  </div>
                )}
              </div>
            </div>
          ))}

          {streamingMessage && (
            <div className="flex justify-start">
              <div className="max-w-2xl px-4 py-3 rounded-lg bg-gray-800 text-gray-100 border border-gray-700">
                {streamingMessage}
                <span className="text-xs block mt-1 text-gray-400">(streaming...)</span>
              </div>
            </div>
          )}

          {currentTool && (
            <div className="flex justify-start">
              <div className={`px-4 py-2 rounded-lg flex items-center gap-2 ${currentTool.state === "running" ? "bg-yellow-900 border border-yellow-700" : "bg-green-900 border border-green-700"}`}>
                {currentTool.state === "running" ? (
                  <>
                    <Loader2 size={16} className="animate-spin text-yellow-400" />
                    <span className="text-sm text-yellow-300">Using `{currentTool.name}` ...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={16} className="text-green-400" />
                    <span className="text-sm text-green-300">✅ {currentTool.name} Finished</span>
                  </>
                )}
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        <div className="border-t border-gray-800 p-4 bg-gray-950">
          <div className="max-w-4xl mx-auto flex gap-2">
            <input type="text" value={inputValue} onChange={(e) => setInputValue(e.target.value)} onKeyDown={handleKeyDown} placeholder="Type your message..." className="flex-1 px-4 py-3 border border-gray-700 bg-gray-800 text-gray-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 placeholder-gray-500" />
            <button onClick={() => handleSendMessage()} className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2">
              {isLoading ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
