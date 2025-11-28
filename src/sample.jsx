import { useState, useEffect, useRef } from 'react';
import { Send, Plus, MessageSquare, Loader2, CheckCircle2 } from 'lucide-react';
import axios from 'axios';

const API_BASE_URL = 'http://127.0.0.1:8080';

const ChatbotApp = () => {
  const [threads, setThreads] = useState([]);
  const [currentThreadId, setCurrentThreadId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [toolStatus, setToolStatus] = useState(null);
  const [streamingMessage, setStreamingMessage] = useState('');
  const [currentTool, setCurrentTool] = useState(null);
  const messagesEndRef = useRef(null);

  // Load threads from API
  const loadThreads = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/threads`);
      const threadList = response.data.threads || [];
      threadList.reverse()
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
  }, [messages, streamingMessage, currentTool]);

  // Load conversation from API
  const loadConversation = async (threadId) => {
    try {
      const response = await axios.get(`${API_BASE_URL}/conversations/${threadId}`);
      const conversationMessages = response.data.messages || [];
      
      // Transform messages to match UI format
      const transformedMessages = conversationMessages.map(msg => {
        if (msg.role === 'human' || msg.role === 'HumanMessage') {
          return { role: 'user', content: msg.content };
        } else if (msg.role === 'ai' || msg.role === 'AIMessage') {
          return { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls };
        } else if (msg.role === 'tool' || msg.role === 'ToolMessage') {
          return { role: 'tool', name: msg.name };
        }
        return msg;
      }).filter(msg => msg.role === 'user' || (msg.role === 'assistant'));
      
      setMessages(transformedMessages);
    } catch (error) {
      console.error('Error loading conversation:', error);
      setMessages([]);
    }
  };

  // Generate a random UUID for thread_id
  const generateThreadId = () => {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  };

  const createNewChat = () => {
    // Generate a random thread_id
    const newThreadId = generateThreadId();
    
    // Set as current thread
    setCurrentThreadId(newThreadId);
    
    // Clear all messages and state for a fresh start
    setMessages([]);
    setStreamingMessage('');
    setToolStatus(null);
    setCurrentTool(null)
    setInputValue('');
    
    // Add to threads list so it appears in the sidebar
    setThreads(prevThreads => {
      // Check if thread already exists to avoid duplicates
      if (!prevThreads.includes(newThreadId)) {
        return [newThreadId, ...prevThreads];
      }
      return prevThreads;
    });
  };

  const switchThread = (threadId) => {
    setCurrentThreadId(threadId);
    loadConversation(threadId);
    setStreamingMessage('');
    setToolStatus(null);
    setCurrentTool(null);
  };

  const handleSendMessage = async () => {
  if (!inputValue.trim() || isLoading) return;

  if (streamingMessage.trim().length > 0) {
  setMessages(prev => [
    ...prev,
    { role: 'assistant', content: streamingMessage }
  ]);
  setStreamingMessage('');
}
  const userMessage = { role: 'user', content: inputValue };
  const updatedMessages = [...messages, userMessage];
  setMessages(updatedMessages);
  const messageToSend = inputValue;
  setInputValue('');
  setToolStatus(null);
  setCurrentTool(null);
  setStreamingMessage(''); 

  try {
    const response = await fetch(`${API_BASE_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: messageToSend, thread_id: currentThreadId })
    });

    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let toolCompleted = false;
    let streamingTimeout = null;


    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        // FINALIZE STREAM HERE
        if (streamingMessage.trim().length > 0) {
          setMessages(prev => [
            ...prev,
            { role: 'assistant', content: streamingMessage }
          ]);
          setStreamingMessage('');
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim().startsWith('data:')) continue;

        const dataStr = line.replace(/^data:\s*/, '').trim();
        if (!dataStr || dataStr === '[DONE]') continue;

        try {
          const parsed = JSON.parse(dataStr);

          if (parsed.role === 'ai' && parsed.tool_calls?.length > 0) {
            const toolCall = parsed.tool_calls[0];
            if (toolCall.name) {
              setIsLoading(true)
              setToolStatus(true)
              // Set current tool running
              setCurrentTool({ name: toolCall.name, state: 'running' });
              
            }

            // Append AI content if exists
            if (parsed.content) {
              setStreamingMessage(prev => prev + parsed.content);
            }
          }

          else if (parsed.role === 'tool') {

            // mark tool as completed
            setCurrentTool(prev => {
              if (!prev) return null;
              return { ...prev, state: 'complete' };
            });

            setToolStatus(false);
            setIsLoading(false);
          }

          // Stream immediately if no tool or tool completed
          else if (parsed.role === 'ai' && parsed.content) {
            if (currentTool && !parsed.tool_calls) {
                setCurrentTool(null);      // stop tool loader
                setToolStatus(false);
                setIsLoading(false);
            }
            setStreamingMessage(prev => prev + parsed.content);
          }

        } catch (err) {
          console.error('Error parsing SSE data:', err);
        }
      }
    }

  } catch (err) {
    console.error('Error sending message:', err);
    setMessages(prev => [
      ...prev,
      { role: 'assistant', content: 'Sorry, I encountered an error. Please try again.' }
    ]);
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
      <div className="flex flex-col max-w-2xl space-y-1">

        {/* Message content */}
        {message.content && (
          <div
            className={`max-w-2xl px-4 py-3 rounded-lg ${
              message.role === 'user'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-100 border border-gray-700'
            }`}
          >
            {message.content}
          </div>
        )}

        {/* Tool executed bubble (only for AI messages with tool_calls) */}
        {message.role === 'assistant' && message.tool_calls?.length > 0 && (
          <div
            className="mt-8 px-2 py-0.5 text-xs rounded-md bg-green-900/30 text-green-300 border border-green-800 max-w-max"
          >
            <span>✅ </span>
            <span>
              {message.tool_calls.length === 1
                ? `${message.tool_calls[0].name} executed`
                : message.tool_calls.map(t => t.name).join(', ') + ' executed'}
            </span>
          </div>
        )}

      </div>
    </div>
  ))}


  {currentTool && (
    <div className="flex justify-start">
      <div
        className={`px-4 py-2 rounded-lg flex items-center gap-2 ${
          currentTool.state === 'running'
            ? 'bg-yellow-900 border border-yellow-700'
            : 'bg-green-900 border border-green-700'
        }`}
      >
        {currentTool.state === 'running' ? (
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

  {/* Streaming AI message */}
  {streamingMessage && (
    <div className="flex justify-start">
      <div className="max-w-2xl px-4 py-3 rounded-lg bg-gray-800 text-gray-100 border border-gray-700">
        {streamingMessage}
      </div>
    </div>
  )}

  {/* Tool status bubble for current running/completed tool */}
  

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