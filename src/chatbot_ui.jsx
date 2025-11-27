import { useState, useEffect, useRef } from 'react';
import { Send, Plus, MessageSquare, Loader2, CheckCircle2 } from 'lucide-react';

const API_BASE_URL = 'http://127.0.0.1:8080';

const ChatbotApp = () => {
  const [threads, setThreads] = useState([]);
  const [currentThreadId, setCurrentThreadId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [toolStatus, setToolStatus] = useState(null);
  const [streamingMessage, setStreamingMessage] = useState('');
  const messagesEndRef = useRef(null);

  // Load threads from API
  const loadThreads = async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/threads`);
      const data = await response.json();
      const threadList = data.threads || [];
      setThreads(threadList);
      
      if (threadList.length > 0 && !currentThreadId) {
        setCurrentThreadId(threadList[0]);
        loadConversation(threadList[0]);
      }
    } catch (error) {
      console.error('Error loading threads:', error);
    }
  };

  // Initialize app
  useEffect(() => {
    loadThreads();
  }, []);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingMessage]);

  // Load conversation from API
  const loadConversation = async (threadId) => {
    try {
      const response = await fetch(`${API_BASE_URL}/conversations/${threadId}`);
      const data = await response.json();
      const conversationMessages = data.messages || [];
      
      // Transform messages to match UI format
      const transformedMessages = conversationMessages.map(msg => {
        if (msg.role === 'human') {
          return { role: 'user', content: msg.content };
        } else if (msg.role === 'ai') {
          return { role: 'assistant', content: msg.content, tool_calls: msg.tool_calls };
        } else if (msg.role === 'tool') {
          return { role: 'tool', content: msg.content, tool_call_id: msg.tool_call_id };
        }
        return msg;
      }).filter(msg => msg.role === 'user' || (msg.role === 'assistant' && msg.content));
      
      setMessages(transformedMessages);
    } catch (error) {
      console.error('Error loading conversation:', error);
      setMessages([]);
    }
  };

  const createNewChat = async () => {
    // Reload threads to check for new ones
    await loadThreads();
  };

  const switchThread = (threadId) => {
    setCurrentThreadId(threadId);
    loadConversation(threadId);
    setStreamingMessage('');
    setToolStatus(null);
  };

  const handleSendMessage = async () => {
    if (!inputValue.trim() || isLoading) return;

    const userMessage = { role: 'user', content: inputValue };
    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);
    setInputValue('');
    setIsLoading(true);
    setStreamingMessage('');
    setToolStatus(null);

    try {
      const response = await fetch(`${API_BASE_URL}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: inputValue,
          thread_id: currentThreadId
        })
      });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let accumulatedContent = '';
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.trim().startsWith('data:')) {
            try {
              const dataStr = line.replace(/^data:\s*/, '').trim();
              if (!dataStr || dataStr === '[DONE]') continue;

              // Parse the response - it's a tuple (message, metadata)
              const parsed = eval('(' + dataStr + ')');
              
              if (Array.isArray(parsed) && parsed.length >= 1) {
                const message = parsed[0];
                
                // Handle tool calls
                if (message.tool_calls && message.tool_calls.length > 0) {
                  const toolCall = message.tool_calls[0];
                  setToolStatus({ name: toolCall.name, state: 'running' });
                }
                
                // Handle AI content
                if (message.content && message.role !== 'tool') {
                  accumulatedContent = message.content;
                  setStreamingMessage(accumulatedContent);
                }
                
                // Mark tool as complete when we get tool message
                if (message.role === 'tool') {
                  setToolStatus(prev => prev ? { ...prev, state: 'complete' } : null);
                }
              }
            } catch (parseError) {
              console.error('Error parsing stream data:', parseError);
            }
          }
        }
      }

      // Finalize message
      if (accumulatedContent) {
        const finalMessages = [
          ...updatedMessages,
          { role: 'assistant', content: accumulatedContent }
        ];
        setMessages(finalMessages);
      }
      
      // Clear tool status after a delay
      if (toolStatus) {
        setTimeout(() => setToolStatus(null), 2000);
      }
      setStreamingMessage('');
      
      // Reload conversation to get the full updated state
      await loadConversation(currentThreadId);
      
    } catch (error) {
      console.error('Error sending message:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  return (
    <div className="flex h-screen bg-gray-900">
      {/* Sidebar */}
      <div className="w-64 bg-gray-950 border-r border-gray-800 flex flex-col">
        <div className="p-4 border-b border-gray-800">
          <h1 className="text-xl font-bold text-gray-100 mb-4">AI Chatbot</h1>
          <button
            onClick={createNewChat}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            <Plus size={20} />
            New Chat
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          <h2 className="text-sm font-semibold text-gray-400 px-2 mb-2">Conversations</h2>
          {threads.map((threadId) => (
            <button
              key={threadId}
              onClick={() => switchThread(threadId)}
              className={`w-full text-left px-3 py-2 rounded-lg mb-1 flex items-center gap-2 transition-colors ${
                currentThreadId === threadId
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-300 hover:bg-gray-800'
              }`}
            >
              <MessageSquare size={16} />
              <span className="text-xs truncate">{threadId}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col bg-gray-900">
        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {messages.map((message, index) => (
            <div
              key={index}
              className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-2xl px-4 py-3 rounded-lg ${
                  message.role === 'user'
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-800 text-gray-100 border border-gray-700'
                }`}
              >
                {message.content}
              </div>
            </div>
          ))}

          {/* Streaming Message */}
          {streamingMessage && (
            <div className="flex justify-start">
              <div className="max-w-2xl px-4 py-3 rounded-lg bg-gray-800 text-gray-100 border border-gray-700">
                {streamingMessage}
              </div>
            </div>
          )}

          {/* Tool Status */}
          {toolStatus && (
            <div className="flex justify-start">
              <div className={`px-4 py-2 rounded-lg flex items-center gap-2 ${
                toolStatus.state === 'running' ? 'bg-yellow-900 border border-yellow-700' : 'bg-green-900 border border-green-700'
              }`}>
                {toolStatus.state === 'running' ? (
                  <>
                    <Loader2 size={16} className="animate-spin text-yellow-400" />
                    <span className="text-sm text-yellow-300">Using `{toolStatus.name}` ...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={16} className="text-green-400" />
                    <span className="text-sm text-green-300">Tool Finished</span>
                  </>
                )}
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Area */}
        <div className="border-t border-gray-800 p-4 bg-gray-950">
          <div className="max-w-4xl mx-auto flex gap-2">
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={handleKeyPress}
              placeholder="Type your message..."
              disabled={isLoading}
              className="flex-1 px-4 py-3 border border-gray-700 bg-gray-800 text-gray-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-900 placeholder-gray-500"
            />
            <button
              onClick={handleSendMessage}
              disabled={isLoading || !inputValue.trim()}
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