import React, { useEffect, useRef, useState } from "react";
import { Send, Plus, MessageSquare, Loader2, CheckCircle2 } from "lucide-react";
import axios from "axios";
import ReactMarkdown from "react-markdown";
import { User, Bot } from "lucide-react";



const API_BASE_URL = "http://127.0.0.1:8080";

// Chatbot UI with:
// - axios for normal GETs
// - fetch() + ReadableStream for SSE (/chat)
// - tool status only (no tool content in AI bubble)

const ChatbotApp = () => {
  const [threads, setThreads] = useState([]);
  const [currentThreadId, setCurrentThreadId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [currentTool, setCurrentTool] = useState(null); // { name, state: 'running'|'complete' }

  const [streamingMessage, setStreamingMessage] = useState("");
  const streamingRef = useRef("");
  streamingRef.current = streamingMessage;

  const abortControllerRef = useRef(null);
  const activeStreamIdRef = useRef(0);
  const messagesEndRef = useRef(null);

  // Scroll to bottom on updates
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streamingMessage, currentTool]);

  // Load threads on mount
  useEffect(() => {
    loadThreads();
  }, []);

  const loadThreads = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/threads`);
      const threadList = (res.data?.threads || []).slice().reverse();
      setThreads(threadList);

      if (!currentThreadId && threadList.length > 0) {
        switchThread(threadList[0]);
      }
    } catch (error) {
      console.error("Error loading threads:", error);
    }
  };

  const loadConversation = async (threadId) => {
    try {
      const res = await axios.get(`${API_BASE_URL}/conversations/${threadId}`);
      const conversationMessages = res.data?.messages || [];

      const normalized = conversationMessages.map((m, i) => {
        const roleRaw = m.role?.toString().toLowerCase();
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
    } catch (error) {
      console.error("Error loading conversation:", error);
      setMessages([]);
    }
  };

  const generateThreadId = () => {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  };

  const finalizeActiveStreamAndAbort = async () => {
    // Abort SSE if active
    if (abortControllerRef.current) {
      try {
        abortControllerRef.current.abort();
      } catch (_) {}
      abortControllerRef.current = null;
    }

    // Flush streamingMessage into messages (local only; backend already saved via /chat)
    const text = streamingRef.current?.trim();
    if (text && text.length > 0) {
      setMessages((prev) => [
        ...prev,
        { id: `a-${Date.now()}`, role: "assistant", content: text },
      ]);
      setStreamingMessage("");
    }
  };

  const createNewChat = () => {
    finalizeActiveStreamAndAbort();

    const newThreadId = generateThreadId();
    setCurrentThreadId(newThreadId);
    setMessages([]);
    setStreamingMessage("");
    setCurrentTool(null);
    setIsLoading(false);
    setInputValue("");

    setThreads((prev) =>
      prev.includes(newThreadId) ? prev : [newThreadId, ...prev]
    );
  };

  const switchThread = (threadId) => {
    finalizeActiveStreamAndAbort();

    setCurrentThreadId(threadId);
    setStreamingMessage("");
    setCurrentTool(null);
    setIsLoading(false);
    loadConversation(threadId);
  };

  // SSE streaming using fetch() (browser-compatible)
  const startSseStream = async (threadId, userContent) => {
    const myStreamId = ++activeStreamIdRef.current;

    // Abort previous stream if any
    if (abortControllerRef.current) {
      try {
        abortControllerRef.current.abort();
      } catch (_) {}
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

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

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        if (controller.signal.aborted) break;

        const { done, value } = await reader.read();
        if (done) {
          if (myStreamId === activeStreamIdRef.current) {
            const finalText = streamingRef.current?.trim();
            if (finalText && finalText.length > 0) {
              setMessages((prev) => [
                ...prev,
                { id: `a-${Date.now()}`, role: "assistant", content: finalText },
              ]);
              setStreamingMessage("");
            }
            setCurrentTool((prev) =>
              prev ? { ...prev, state: "complete" } : prev
            );
            setCurrentTool(null);
            setIsLoading(false);
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;

          const isData = line.startsWith("data:");
          const payload = isData ? line.replace(/^data:\s*/, "") : line;
          if (!payload || payload === "[DONE]") continue;

          let parsed;
          try {
            parsed = JSON.parse(payload);
          } catch (err) {
            // Non-JSON, append raw
            setStreamingMessage((prev) => prev + payload + "\n");
            continue;
          }

          // 🔧 TOOL LOGIC (Option C) – status only, no tool content
          if (parsed.role === "ai" || parsed.role === "assistant") {
            if (parsed.tool_calls && parsed.tool_calls.length > 0 && parsed.tool_calls[0].name.length > 0) {
              const toolName = parsed.tool_calls[0].name || "tool";
              // show loader UI (separate bubble)
              setCurrentTool({ name: toolName, state: "running" });
              setIsLoading(true);

              // ❌ DO NOT append parsed.content here (agent “thinking” or tool prompt)
              continue;
            }

            // Normal AI content streaming
            if (parsed.content) {
              setStreamingMessage((prev) => prev + parsed.content.replace(/\n/g, "  \n"));
            }
          } else if (parsed.role === "tool") {
            // ❌ Hide tool content: DO NOT append parsed.content
            // Just mark tool as finished
            setCurrentTool((prev) =>
              prev ? { ...prev, state: "complete" } : prev
            );
            setIsLoading(false);
          } else {
            // Anything else with content, just append
            if (parsed.content) {
              setStreamingMessage((prev) => prev + parsed.content.replace(/\n/g, "  \n"));
            }
          }
        }
      }
    } catch (err) {
      if (err.name === "AbortError") {
        console.log("SSE aborted");
      } else {
        console.error("Error in SSE stream:", err);
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "assistant",
            content: "Sorry — an error occurred while processing the response.",
          },
        ]);
      }
      setIsLoading(false);
      setCurrentTool(null);
    }
  };

  const handleSendMessage = async () => {
    if (!inputValue.trim()) return;

    if (isLoading) {
      await finalizeActiveStreamAndAbort();
    }

    const userContent = inputValue.trim();
    setInputValue("");

    // Append user message locally
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", content: userContent },
    ]);

    // Ensure we have thread id
    let threadToUse = currentThreadId;
    if (!threadToUse) {
      threadToUse = generateThreadId();
      setCurrentThreadId(threadToUse);
      setThreads((prev) => [threadToUse, ...prev]);
    }

    // /chat handles persistence for both user + assistant
    startSseStream(threadToUse, userContent);
  };

  const handleKeyPress = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const shouldRenderMessage = (msg) => {
    if (!msg) return false;
    if (msg.role === "tool") return false; // hide stored tool messages if any
    if (!msg.content) return false;
    return true;
  };

  return (
    <div className="flex h-screen bg-gray-800">
      {/* Sidebar */}
      <div className="w-70 bg-zinc-800 border-r border-zinc-800 flex flex-col">
        <div className="p-4 border-b border-zinc-800">
          <h1 className="text-xl font-bold text-gray-100 mb-4">AI Chatbot</h1>
          <button
            onClick={createNewChat}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-zinc-600 text-white rounded-lg hover:bg-zinc-700 transition-colors"
          >
            <Plus size={20} />
            New Chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          <h2 className="text-sm font-semibold text-gray-400 px-2 mb-2">
            Conversations
          </h2>
          {threads.map((threadId) => (
            <button
              key={threadId}
              onClick={() => switchThread(threadId)}
              className={`w-full text-left px-3 py-2 rounded-lg mb-1 flex items-center gap-2 transition-colors ${
                currentThreadId === threadId
                  ? "bg-zinc-600 text-white"
                  : "text-gray-300 hover:bg-gray-800"
              }`}
            >
              <MessageSquare size={16} />
              <span className="text-xs truncate">{threadId}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col bg-zinc-900 flex-wrap">
        {/* Messages */}
        <div className="flex-1 overflow-y-auto scroll- p-6 space-y-4 px-12 mx-10 no-scrollbar">
          {messages.filter(shouldRenderMessage).map((message, index) => (
          <div
            key={message.id ?? index}
            className="flex items-start gap-3 w-full"
          >
            {/* Avatar */}
            <div className="w-8 h-8 flex items-center justify-center rounded-md
              shrink-0 mt-1"
              style={{
                backgroundColor: message.role === "user" ? "#facc15" : "#ef4444" // Yellow & Red
              }}
            >
              {message.role === "user" ? (
                <User size={18} className="text-black font-bold" />
              ) : (
                <Bot size={18} className="text-black font-bold" />
              )}
            </div>

            {/* Message Bubble */}
            <div
              className={`max-w-[85%] px-5 py-3 rounded-lg shadow-lg ${
                message.role === "user"
                  ? "dark:bg-slate-700 text-white border border-slate-800"
                  : " text-white "
              }`}
            >
              <ReactMarkdown>{message.content}</ReactMarkdown>
            </div>
          </div>
        ))}


          {/* Tool status bubble */}
          {currentTool && (
            <div className="flex justify-start">
              <div
                className={`px-4 py-2 rounded-lg flex items-center gap-2 ${
                  currentTool.state === "running"
                    ? "bg-yellow-900 border border-yellow-700"
                    : "bg-green-900 border border-green-700"
                }`}
              >
                {currentTool.state === "running" ? (
                  <>
                    <Loader2 size={16} className="animate-spin text-yellow-400" />
                    <span className="text-sm text-yellow-300">
                      Using `{currentTool.name}` ...
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={16} className="text-green-400" />
                    <span className="text-sm text-green-300">
                      ✅ {currentTool.name} Finished
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Streaming AI message */}
          {streamingMessage && (
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 flex items-center justify-center rounded-full
                bg-gray-700 text-gray-300 border border-gray-600"
              >
                <Bot size={18} />
              </div>
              <div className="max-w-2xl px-4 py-3 rounded-lg  text-gray-100 ">
                
                  <ReactMarkdown>{streamingMessage}</ReactMarkdown>
                
              </div>
            </div>
            
          )}

          

          <div ref={messagesEndRef} />
        </div>

        {/* Input Area */}
        <div className="p-4 ">
          <div className="max-w-4xl mx-auto flex gap-2">
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleKeyPress}
              placeholder="Type your message..."
              disabled={false}
              className="flex-1 px-4 py-3 border border-zinc-800 bg-zinc-800 text-gray-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-zinc-500 placeholder-gray-500"
            />
            <button
              onClick={handleSendMessage}
              disabled={!inputValue.trim()}
              className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-700 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
            >
              {isLoading ? (
                <Loader2 size={20} className="animate-spin" />
              ) : (
                <Send size={20} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ChatbotApp;
