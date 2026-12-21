import { Children, isValidElement, useContext } from 'react';
import SelectMenu from './SelectMenu.jsx';
import { Appearance } from '../shared/appearance.js';

// Keeps conditional and grouped options declarative while sharing the app's
// keyboard controls, theme, dialog portal and large-list virtualization.
export default function ChoiceMenu({children,value,onChange,'aria-label':label,className='',disabled,id,compact=true}){
  const dark=useContext(Appearance);
  const options=Children.toArray(children).filter(isValidElement).map(({props})=>({
    label:Children.toArray(props.children).join(''),value:String(props.value),disabled:props.disabled,
  }));
  return <SelectMenu id={id} compact={compact} ariaLabel={label} isDark={dark} disabled={disabled}
    className={'choice-menu '+className} value={String(value??'')} options={options} onChange={next=>onChange({target:{value:next}})}/>;
}
