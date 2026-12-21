// Keep the overview's "continue" suggestion separate from the currently open
// editor. A deliberate close stores an empty marker, not the previous issue.
export const openIssueKey='workbench.open-issue';
export const selectedIssueKey='workbench.selected-issue';
export const issueId=value=>typeof value==='string'&&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)?value:'';

export function previousIssue(request,storage){
  if(request?.id)return '';
  try{
    const saved=storage??localStorage;
    return issueId(saved.getItem(openIssueKey)??saved.getItem(selectedIssueKey));
  }
  catch{return '';}
}

export function resumeIssue(id,project,items,backups){
  if(!issueId(id))return null;
  const issue=items.find(row=>row.id===id);
  if(!issue||issue.phase==='closed'||project&&issue.project!==project)return null;
  // A new editor can retain its draft key after its first explicit save.
  if(backups.some(row=>row.key==='draft:'+id||row.key.startsWith('draft:')&&row.issue?.id===id))
    return {reviewDraft:true};
  return {id};
}
