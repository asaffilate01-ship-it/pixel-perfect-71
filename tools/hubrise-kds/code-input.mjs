// Never infer a credential from multiple words or a pasted URL.
export function cleanCode(raw) {
  const value = raw.replace(/[\u200B\uFEFF]/gu, "").trim();
  if (!value || value.length > 512 || /[\s\p{Cc}\p{Cf}]/u.test(value) ||
      /^(?:[a-z][a-z0-9+.-]*:|\/\/|www\.|[?#]|(?:code|state|access_token)=)/i.test(value)) return "";
  return value;
}
