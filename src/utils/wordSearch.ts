/** Every word typed appears somewhere in the text, in any order ("aclc mandaue"). */
export function hasEveryWord(text: string, query: string): boolean {
  const key = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => key.includes(word));
}
