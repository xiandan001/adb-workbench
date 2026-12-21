'use strict';
const path=require('node:path');

function projectBook(config,plans,checkIdentity,scan){
  const roots=()=>[config.root,...(config.recent||[])].filter(Boolean);
  const info=root=>({root:root.file,name:root.name||path.basename(root.file),editor:root.editor});
  function select(root){
    config.recent=roots().filter(item=>item.file!==root.file).slice(0,11);
    config.root=root;
  }
  async function resolve(file){
    const root=roots().find(item=>item.file===file);
    if(!root)throw Object.assign(Error('PROJECT'),{code:'PROJECT'});
    await checkIdentity(root);
    return root;
  }
  async function projects(){
    const rows=[];
    for(const root of roots()){
      try{
        await checkIdentity(root);
        const details=await scan.inspectProject(root.file);
        rows.push({...info(root),...details});
      }catch{/* A disconnected project must not hide remaining projects. */}
    }
    return rows;
  }
  async function targets(root,project){
    if(!root||!project)return [];
    const list=[];
    for(const module of project.modules){
      for(const plan of await plans.targets(root.file,module.path)){
        list.push({...plan,module:module.path,root:root.file});
      }
    }
    return list;
  }
  return {select,resolve,projects,targets,list:()=>roots().map(info)};
}
module.exports={projectBook};
