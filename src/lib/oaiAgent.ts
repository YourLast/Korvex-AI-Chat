import { oaiError } from './oai';
import type { AgentReq, ChatPart, OaiMsg } from './upstream';

export const MAX_IMAGE = 12 * 1024 * 1024;

export type InPart = { type?: string; text?: string; image_url?: string | { url?: string } };
export type InToolCall = { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } | null };
export type InMsg = { role?: string; content?: string | InPart[] | null; name?: string; tool_calls?: InToolCall[] | null; tool_call_id?: unknown; reasoning_content?: unknown };
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };

export const MAX_TOOLS = 128;
export const textOf = (c: InMsg['content']) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('\n') : '');
export const isAgent = (b: { tools?: unknown }, msgs: InMsg[]) =>
  (Array.isArray(b.tools) && b.tools.length > 0) || msgs.some((m) => m?.role === 'tool' || (m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0));

export function userParts(m: InMsg, i: number): { parts: ChatPart[]; urls: string[] } | { error: Response } {
  if (!Array.isArray(m.content)) return { error: oaiError(400, `messages[${i}].content: строка или массив частей`, 'invalid_content', { param: `messages[${i}].content` }) };
  const parts: ChatPart[] = [];
  const urls: string[] = [];
  for (const [j, p] of m.content.entries()) {
    if (p?.type === 'text') { parts.push({ type: 'text', text: p.text ?? '' }); urls.push(''); continue; }
    if (p?.type === 'image_url') {
      const url = typeof p.image_url === 'string' ? p.image_url : p.image_url?.url ?? '';
      const d = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
      if (!d) return { error: oaiError(400, 'Картинка — только data:image/png|jpeg|webp|gif;base64,… (внешние адреса не загружаются)', 'invalid_image_url', { param: `messages[${i}].content[${j}]` }) };
      const buf = Buffer.from(d[2], 'base64');
      if (buf.length > MAX_IMAGE) return { error: oaiError(413, 'Картинка больше 12 МБ', 'image_too_large', { param: `messages[${i}].content[${j}]` }) };
      parts.push({ type: 'image', image: buf, mediaType: d[1] });
      urls.push(url);
      continue;
    }
    return { error: oaiError(400, `Часть «${p?.type}» не поддерживается (text, image_url)`, 'unsupported_content_part', { param: `messages[${i}].content[${j}]` }) };
  }
  return { parts, urls };
}

export function toAgent(msgs: InMsg[]): { system: string[]; out: OaiMsg[] } | { error: Response } {
  const system: string[] = [];
  const out: OaiMsg[] = [];
  const bad = (i: number, msg: string, param = `messages[${i}]`) => ({ error: oaiError(400, msg, 'invalid_messages', { param }) });
  for (const [i, m] of msgs.entries()) {
    const role = m?.role;
    if (role === 'system' || role === 'developer') { system.push(textOf(m.content)); continue; }
    if (role === 'user') {
      if (typeof m.content === 'string') { out.push({ role: 'user', content: m.content }); continue; }
      const u = userParts(m, i);
      if ('error' in u) return u;
      out.push({ role: 'user', content: u.parts.map((p, j) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: u.urls[j] } })) });
      continue;
    }
    if (role === 'assistant') {
      const calls: ToolCall[] = [];
      if (m.tool_calls != null && !Array.isArray(m.tool_calls)) return bad(i, `messages[${i}].tool_calls: массив вызовов`, `messages[${i}].tool_calls`);
      for (const [j, c] of (m.tool_calls ?? []).entries()) {
        const fn = c?.function;
        if (!fn || typeof fn.name !== 'string' || !fn.name) return bad(i, `messages[${i}].tool_calls[${j}]: нужен function.name`, `messages[${i}].tool_calls[${j}]`);
        if (typeof c.id !== 'string' || !c.id) return bad(i, `messages[${i}].tool_calls[${j}]: нужен id`, `messages[${i}].tool_calls[${j}]`);
        const args = typeof fn.arguments === 'string' ? fn.arguments : fn.arguments == null ? '{}' : JSON.stringify(fn.arguments);
        calls.push({ id: c.id, type: 'function', function: { name: fn.name, arguments: args } });
      }
      const text = textOf(m.content);
      out.push({ role: 'assistant', content: text || (calls.length ? null : ''), ...(calls.length ? { tool_calls: calls } : {}),
        ...(typeof m.reasoning_content === 'string' && m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}) });
      continue;
    }
    if (role === 'tool') {
      if (typeof m.tool_call_id !== 'string' || !m.tool_call_id) return bad(i, `messages[${i}].tool_call_id: нужен id вызова, на который это ответ`, `messages[${i}].tool_call_id`);
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: textOf(m.content) });
      continue;
    }
    return { error: oaiError(400, `messages[${i}].role «${role}» не поддерживается (system, developer, user, assistant, tool)`, 'unsupported_role', { param: `messages[${i}].role` }) };
  }
  if (!out.some((m) => m.role === 'user' || m.role === 'tool')) return { error: oaiError(400, 'Нужно хотя бы одно сообщение user', 'invalid_messages', { param: 'messages' }) };
  return { system, out };
}

export function agentParams(b: { tools?: unknown; tool_choice?: unknown; parallel_tool_calls?: unknown; max_tokens?: unknown; max_completion_tokens?: unknown }):
  Omit<AgentReq, 'messages'> | { error: Response } {
  const err = (msg: string, code: string, param: string) => ({ error: oaiError(400, msg, code, { param }) });
  let tools: unknown[] | undefined;
  if (b.tools != null) {
    if (!Array.isArray(b.tools)) return err('tools: массив инструментов', 'invalid_tools', 'tools');
    if (b.tools.length > MAX_TOOLS) return err(`Слишком много инструментов (${b.tools.length}; не больше ${MAX_TOOLS})`, 'too_many_tools', 'tools');
    tools = [];
    for (const [i, t] of b.tools.entries()) {
      const x = t as { type?: unknown; function?: { name?: unknown; description?: unknown; parameters?: unknown } | null };
      if (x?.type !== 'function') return err(`tools[${i}]: поддерживаются только инструменты type "function"`, 'invalid_tools', `tools[${i}]`);
      const fn = x.function;
      if (!fn || typeof fn.name !== 'string' || !fn.name.trim()) return err(`tools[${i}]: нужен function.name`, 'invalid_tools', `tools[${i}].function.name`);
      if (fn.parameters != null && (typeof fn.parameters !== 'object' || Array.isArray(fn.parameters))) return err(`tools[${i}].function.parameters: JSON Schema (объект)`, 'invalid_tools', `tools[${i}].function.parameters`);
      tools.push({ type: 'function', function: { name: fn.name, ...(typeof fn.description === 'string' ? { description: fn.description } : {}), ...(fn.parameters ? { parameters: fn.parameters } : {}) } });
    }
    if (!tools.length) tools = undefined;
  }
  let toolChoice: unknown;
  const tc = b.tool_choice as { type?: unknown; function?: { name?: unknown } } | string | undefined | null;
  if (tc != null && tools) {
    if (typeof tc === 'string') {
      if (!['auto', 'none', 'required'].includes(tc)) return err('tool_choice: auto, none, required или {"type": "function", "function": {"name": …}}', 'invalid_tool_choice', 'tool_choice');
      toolChoice = tc;
    } else if (tc && typeof tc === 'object' && tc.type === 'function' && typeof tc.function?.name === 'string') {
      if (!tools.some((t) => (t as { function: { name: string } }).function.name === tc.function!.name)) return err(`tool_choice: инструмента «${tc.function.name}» нет в tools`, 'invalid_tool_choice', 'tool_choice');
      toolChoice = { type: 'function', function: { name: tc.function.name } };
    } else return err('tool_choice: auto, none, required или {"type": "function", "function": {"name": …}}', 'invalid_tool_choice', 'tool_choice');
  }
  const mt = b.max_completion_tokens ?? b.max_tokens;
  let maxTokens: number | undefined;
  if (mt != null) {
    if (typeof mt !== 'number' || !Number.isInteger(mt) || mt < 1) return err('max_tokens / max_completion_tokens: целое число больше 0', 'invalid_max_tokens', b.max_completion_tokens != null ? 'max_completion_tokens' : 'max_tokens');
    maxTokens = mt;
  }
  const parallelToolCalls = typeof b.parallel_tool_calls === 'boolean' ? b.parallel_tool_calls : undefined;
  return { tools, toolChoice, parallelToolCalls, maxTokens };
}
