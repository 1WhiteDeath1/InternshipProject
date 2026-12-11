// Hero figures drop the paise - "Rs 12,340" reads from across the room.
export const bigMoney = (n: number | null | undefined) =>
  `Rs ${Math.round(typeof n === 'number' && !Number.isNaN(n) ? n : 0).toLocaleString('en-US')}`;
