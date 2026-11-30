"""LLM wrapper — use muse-memory with an existing OpenAI-compatible client.

Mirrors packages/js/src/llm.ts (synchronous Python form)::

    from muse_memory import MuseMemory, with_memory

    mem = MuseMemory()
    client = with_memory(openai_client, mem)

On every call the wrapper recalls relevant memories and injects them as
context, then retains what the exchange taught (user corrections, new
facts) so the agent gets smarter over time. Works with any client shaped
like ``{chat: {completions: {create(params)}}}`` — OpenAI, OpenRouter,
Ollama, or a local stub. The wrapped ``create`` accepts either a params
dict (``create({...})``) or keyword arguments (``create(messages=[...],
model=...)``) and calls the underlying client the same way it was
invoked. Streaming (``stream=True``) is NOT wrapped: streaming calls
pass straight through without recall/retain.

Recall and retain are best-effort: a failed recall never breaks the
call, and a failed retain (including a defense block on a secret in the
exchange — secrets are never stored) never fails a completed call.
"""

from __future__ import annotations


def _message_text(m) -> str:
    if isinstance(m, str):
        return m
    if isinstance(m, dict):
        content = m.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts = []
            for p in content:
                if isinstance(p, dict) and "text" in p:
                    parts.append(str(p["text"]))
            return " ".join(parts)
        return ""
    content = getattr(m, "content", None)
    if isinstance(content, str):
        return content
    return ""


def _role(m):
    if isinstance(m, dict):
        return m.get("role")
    return getattr(m, "role", None)


def _assistant_text(res) -> str:
    choices = None
    if isinstance(res, dict):
        choices = res.get("choices")
    else:
        choices = getattr(res, "choices", None)
    if not choices:
        return ""
    first = choices[0]
    if isinstance(first, dict):
        return _message_text(first.get("message"))
    return _message_text(getattr(first, "message", None))


class _MemoryCompletions:
    """chat.completions stand-in: recall → inject → call → retain."""

    def __init__(self, orig_create, mem, container_tag, recall_limit,
                 store_exchanges, context_header):
        self._orig_create = orig_create
        self._mem = mem
        self._tag = container_tag
        self._limit = recall_limit
        self._store = store_exchanges
        self._header = context_header

    def create(self, params=None, **kwargs):
        if params is None:
            params_dict = dict(kwargs)
            as_kwargs = True
        elif isinstance(params, dict):
            params_dict = {**params, **kwargs}
            as_kwargs = False
        else:
            # Unexpected positional form: pass straight through.
            return self._orig_create(params, **kwargs)

        if params_dict.get("stream"):
            return self._call(params_dict, as_kwargs)

        messages = params_dict.get("messages") or []
        if not isinstance(messages, list):
            messages = []
        user_turns = [_message_text(m) for m in messages
                      if _role(m) == "user"]
        query = "\n".join(t for t in user_turns if t)
        out_messages = list(messages)
        if query:
            try:
                hits = self._mem.recall(query, containerTag=self._tag,
                                        limit=self._limit)
                if hits:
                    context = (self._header + "\n"
                               + "\n".join(f"- {h.text}" for h in hits))
                    out_messages = ([{"role": "system", "content": context}]
                                    + list(messages))
            except Exception:
                # Recall is best-effort; a failed recall must not break
                # the call.
                pass
        res = self._call({**params_dict, "messages": out_messages},
                         as_kwargs)
        if self._store and query:
            try:
                reply_text = _assistant_text(res)
                self._mem.retain(query, containerTag=self._tag,
                                 source="llm")
                if reply_text:
                    self._mem.retain(reply_text, containerTag=self._tag,
                                     source="llm")
            except Exception:
                # Retain is best-effort; never fail the call on a storage
                # error (including a defense block on a secret).
                pass
        return res

    def _call(self, params_dict, as_kwargs):
        if as_kwargs:
            return self._orig_create(**params_dict)
        return self._orig_create(params_dict)


class _MemoryChat:
    """chat stand-in: only completions is wrapped; the rest delegates."""

    def __init__(self, orig_chat, completions):
        self._orig_chat = orig_chat
        self.completions = completions

    def __getattr__(self, name):
        return getattr(self._orig_chat, name)


class _WithMemoryClient:
    """Client stand-in: only chat.completions.create is wrapped."""

    def __init__(self, client, mem, container_tag="default", recall_limit=5,
                 store_exchanges=True,
                 context_header="Relevant memories about the user:"):
        self._client = client
        orig_create = client.chat.completions.create
        self.chat = _MemoryChat(
            client.chat,
            _MemoryCompletions(orig_create, mem, container_tag,
                               recall_limit, store_exchanges,
                               context_header),
        )

    def __getattr__(self, name):
        return getattr(self._client, name)


def with_memory(client, mem, container_tag: str = "default",
                recall_limit: int = 5, store_exchanges: bool = True,
                context_header: str = "Relevant memories about the user:"):
    """Wrap an OpenAI-compatible client with memory recall + retain.

    ``client`` is any object shaped like
    ``{chat: {completions: {create(params)}}}``; ``mem`` is a MuseMemory
    client or MemoryEngine (anything with ``recall``/``retain``).
    Returns a wrapper of the same shape — the original client is not
    modified.
    """
    return _WithMemoryClient(client, mem, container_tag, recall_limit,
                             store_exchanges, context_header)
