import {createPortal} from 'react-dom';
import {useLayoutEffect,useRef,useState} from 'react';

// The portal host never changes. Moving its DOM node keeps the same editor,
// subscriptions, and live task state even when the page changes sides.
export default function DockPage({target,children}){
  const origin=useRef(null);
  const [host]=useState(()=>{
    const node=document.createElement('div');
    node.style.display='contents';
    return node;
  });
  useLayoutEffect(()=>{
    const container=target||origin.current;
    container.append(host);
    return ()=>host.remove();
  },[target,host]);
  return <><div ref={origin} style={{display:'contents'}}/>{createPortal(children,host)}</>;
}
