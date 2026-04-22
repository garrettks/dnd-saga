/**
 * Strips `<action>...</action>` blocks (same idea as server dmNarrationExtract).
 *
 * - **`streaming`**: only removes **closed** pairs. Do not strip a trailing unclosed tag —
 *   the model often opens `<action>` long before `</action>`, and removing the tail would
 *   blank the whole bubble until the tag closes.
 * - **`final`** (default): also removes any trailing unclosed `<action>…` fragment.
 */
export function stripNarrationActionDisplay(
  raw: string,
  mode: 'streaming' | 'final' = 'final'
): string {
  // Fresh RegExp each call — global regex has mutable lastIndex across invocations.
  let s = raw.replace(/<action\b[^>]*>\s*([\s\S]*?)\s*<\/action>/gi, '').trim();
  // Strip <ask> sentinel tags (stored in chat_history to track clarification turns).
  s = s.replace(/<ask>([\s\S]*?)<\/ask>/gi, '$1').trim();
  if (mode === 'final') {
    s = s.replace(/<action\b[^>]*>[\s\S]*$/i, '').trim();
    s = s.replace(/<ask>[\s\S]*$/i, '').trim();
  }
  return s;
}
