/** "Maj Ali" - prefixes the rank unless the stored name already starts with it. */
export const displayName = (rank: string | null, name: string | null) =>
  `${rank && name && !name.toLowerCase().startsWith(rank.toLowerCase()) ? rank + ' ' : ''}${name || '—'}`;
