const { createHash } = require('node:crypto');
const { conversationMessage } = require('./ai-workspace-history.cjs');

// Old reports stored only the last five parent messages. Follow their real
// turn ids, never a title, timestamp or workspace id (new chats reuse those).
// Read only one full report at a time; retain compact messages, not previews.
async function legacyThreads(items, readReport) {
  const nodes = new Map();
  for (const row of items) {
    if (row.conversationId) continue;
    try {
      const report = await readReport(row);
      const evidence = createHash('sha256').update(JSON.stringify(report.preview.entries)).digest('hex');
      nodes.set(row.turnId, { evidence, message: conversationMessage(report), prior: report.conversation || [], children: [] });
      row.turnCount = (report.conversation?.length || 0) + 1;
    } catch { /* Leave corrupt records individually removable. */ }
  }
  for (const node of nodes.values()) {
    const parent = nodes.get(node.prior.at(-1)?.id);
    if (parent && parent !== node) parent.children.push(node);
  }
  const groups = [];
  // The index is newest first. Only accept contiguous, unambiguous chains
  // whose overlapping message ids match the older snapshot.
  for (const row of [...items].reverse()) {
    const node = nodes.get(row.turnId);
    if (!node) continue;
    const last = node.prior.at(-1);
    const parent = nodes.get(last?.id);
    const group = parent?.group;
    if (group && parent.children.length === 1 && parent.evidence === node.evidence && row.kind === 'followup'
      && parent.message.question === last.question && parent.message.summary === last.summary
      && group.messages.length >= node.prior.length
      && node.prior.every((value, i) => group.messages.at(i - node.prior.length).id === value.id)) {
      group.members.push(row);
      group.messages.push(node.message);
      node.group = group;
    } else {
      node.group = { members: [row], messages: [...node.prior, node.message] };
      groups.push(node.group);
    }
  }
  return groups;
}

module.exports = { legacyThreads };
