// Session text is local evidence, not instructions. Keep tool/system messages intact.
export function sessionDateGroup(value, now = Date.now()) {
  if (!value) return 'older';
  const today = new Date(now);
  today.setHours(0,0,0,0);
  const day = new Date(value);
  if (day >= today) return 'today';
  today.setDate(today.getDate()-1);
  if (day >= today) return 'yesterday';
  today.setDate(today.getDate()-5);
  return day >= today ? 'week' : 'older';
}

export function sessionContext(message) {
  return message.context === true || message.role === 'system' || message.role === 'tool';
}

export function sessionHighlight(page,index,keyword) {
  const start = page.offsetInMessage;
  if (!keyword || page.messageIndex !== index + page.offset || page.matchIndex < 0 ||
      !Number.isSafeInteger(start) || start < 0) return null;
  const text = page.messages[index].text;
  if (text.slice(start,start + keyword.length).toLowerCase() !== keyword.toLowerCase()) return null;
  return [text.slice(0,start), text.slice(start,start + keyword.length), text.slice(start + keyword.length)];
}

export function nextMatch(index,count,direction) {
  return !count ? 0 : (index < 0 ? direction < 0 ? count - 1 : 0 : (index + direction + count) % count);
}
