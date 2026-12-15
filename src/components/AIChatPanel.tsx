'use client';

import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Send, X, Sparkles, Plus, History, ChevronLeft, Trash2 } from 'lucide-react';
import Spinner from '@/components/ui/Spinner';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

const SUGGESTIONS = [
  'How is each batch doing?',
  'What is my profit this month?',
  'Which orders are at risk?',
  'Any mortality or health alerts?',
];

/** Render `**bold**` spans; anything else is passed through as-is. */
function renderInline(text: string, keyPrefix: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => {
    const bold = part.match(/^\*\*([^*]+)\*\*$/);
    if (bold) return <strong key={`${keyPrefix}-${i}`}>{bold[1]}</strong>;
    return <span key={`${keyPrefix}-${i}`}>{part}</span>;
  });
}

/** Turn the assistant's light markdown into clean, readable text. */
function FormattedMessage({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return (
    <div className="space-y-1">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        const bullet = trimmed.match(/^[*\-]\s+(.*)$/);
        if (bullet) {
          return (
            <div key={i} className="flex gap-2">
              <span className="select-none">•</span>
              <span>{renderInline(bullet[1], `b${i}`)}</span>
            </div>
          );
        }
        return <p key={i}>{renderInline(trimmed, `p${i}`)}</p>;
      })}
    </div>
  );
}

export default function AIChatPanel() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [view, setView] = useState<'chat' | 'history'>('chat');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && view === 'chat' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading, open, view]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || loading) return;

    const nextMessages: ChatMessage[] = [...messages, { role: 'user', content: question }];
    setError(null);
    setMessages(nextMessages);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: question, conversationId: conversationId ?? undefined }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const detail = Array.isArray(data.error)
          ? data.error.map((e: { message?: string }) => e?.message).filter(Boolean).join(', ')
          : data.error;
        setError(typeof detail === 'string' && detail ? detail : 'Failed to get an answer.');
        return;
      }

      if (typeof data.conversationId === 'string') setConversationId(data.conversationId);
      setMessages([...nextMessages, { role: 'assistant', content: data.answer }]);
    } catch (err) {
      console.error('AI chat request failed:', err);
      setError('Failed to reach the assistant.');
    } finally {
      setLoading(false);
    }
  };

  const startNewChat = () => {
    setMessages([]);
    setConversationId(null);
    setError(null);
    setInput('');
    setView('chat');
  };

  const openHistory = async () => {
    setView('history');
    setHistoryLoading(true);
    try {
      const res = await fetch('/api/ai/conversations');
      const data = await res.json().catch(() => ({}));
      setConversations(Array.isArray(data.conversations) ? data.conversations : []);
    } catch (err) {
      console.error('Failed to load conversations:', err);
    } finally {
      setHistoryLoading(false);
    }
  };

  const loadConversation = async (id: string) => {
    setView('chat');
    setHistoryLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/ai/conversations/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'Failed to load conversation.');
        return;
      }
      setConversationId(id);
      setMessages(
        (data.messages || []).map((m: ChatMessage) => ({ role: m.role, content: m.content }))
      );
    } catch (err) {
      console.error('Failed to load conversation:', err);
      setError('Failed to load conversation.');
    } finally {
      setHistoryLoading(false);
    }
  };

  const deleteConversation = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await fetch(`/api/ai/conversations/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Failed to delete conversation:', err);
    }
    setConversations((list) => list.filter((c) => c.id !== id));
    if (id === conversationId) startNewChat();
  };

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          aria-label="Ask the farm assistant"
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-blue-600 px-4 py-3 text-white shadow-lg transition-colors hover:bg-blue-700"
        >
          <MessageCircle size={20} />
          <span className="text-sm font-medium">Ask AI</span>
        </button>
      )}

      {open && (
        <div className="fixed bottom-5 right-5 z-40 flex h-[30rem] w-[22rem] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-800">
          <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 dark:border-gray-700">
            <div className="flex items-center gap-2">
              {view === 'history' ? (
                <button
                  onClick={() => setView('chat')}
                  aria-label="Back to chat"
                  className="rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <ChevronLeft size={18} />
                </button>
              ) : (
                <Sparkles size={18} className="text-blue-600 dark:text-blue-400" />
              )}
              <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                {view === 'history' ? 'Chat history' : 'Farm Assistant'}
              </h3>
            </div>
            <div className="flex items-center gap-1">
              {view === 'chat' && (
                <button
                  onClick={openHistory}
                  aria-label="Chat history"
                  title="History"
                  className="rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <History size={18} />
                </button>
              )}
              {view === 'chat' && messages.length > 0 && (
                <button
                  onClick={startNewChat}
                  aria-label="Start a new chat"
                  title="New chat"
                  className="rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  <Plus size={18} />
                </button>
              )}
              <button
                onClick={() => setOpen(false)}
                aria-label="Close assistant"
                className="rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {view === 'history' ? (
            <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
              {historyLoading && (
                <div className="flex justify-center py-6">
                  <Spinner size="small" />
                </div>
              )}
              {!historyLoading && conversations.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">No saved chats yet.</p>
              )}
              {conversations.map((c) => (
                <button
                  key={c.id}
                  onClick={() => loadConversation(c.id)}
                  className="group flex w-full items-center justify-between gap-2 rounded border border-gray-200 px-3 py-2 text-left hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-gray-800 dark:text-gray-100">
                      {c.title || 'Untitled chat'}
                    </span>
                    <span className="block text-xs text-gray-400">
                      {new Date(c.updated_at).toLocaleString()}
                    </span>
                  </span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Delete chat"
                    onClick={(e) => deleteConversation(c.id, e)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') deleteConversation(c.id, e as unknown as React.MouseEvent);
                    }}
                    className="shrink-0 rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-red-600 dark:hover:bg-gray-600"
                  >
                    <Trash2 size={15} />
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <>
              <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
                {messages.length === 0 && !loading && (
                  <div className="space-y-2">
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Ask a question about your farm, e.g.:
                    </p>
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        onClick={() => send(s)}
                        className="block w-full rounded border border-gray-200 px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}

                {messages.map((m, i) => (
                  <div
                    key={i}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                        m.role === 'user'
                          ? 'whitespace-pre-wrap bg-blue-600 text-white'
                          : 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-100'
                      }`}
                    >
                      {m.role === 'assistant' ? <FormattedMessage content={m.content} /> : m.content}
                    </div>
                  </div>
                ))}

                {loading && (
                  <div className="flex justify-start">
                    <div className="flex items-center gap-2 rounded-lg bg-gray-100 px-3 py-2 dark:bg-gray-700">
                      <Spinner size="small" />
                      <span className="text-sm text-gray-500 dark:text-gray-300">Thinking…</span>
                    </div>
                  </div>
                )}

                {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  send(input);
                }}
                className="flex items-center gap-2 border-t border-gray-200 px-3 py-2 dark:border-gray-700"
              >
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask about your farm…"
                  className="flex-1 rounded border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim()}
                  aria-label="Send"
                  className="rounded bg-blue-600 p-2 text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send size={18} />
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </>
  );
}
