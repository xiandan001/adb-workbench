export default function FirmwareModes({ariaLabel,value,options,onChange,disabled}){
  return <div className="fw-modes" role="group" aria-label={ariaLabel}>
    {options.map(item=><button key={item.value} type="button" aria-pressed={value===item.value}
      disabled={disabled} data-destructive={item.value==='format-all-download'}
      onClick={()=>onChange(item.value)}>{item.label}</button>)}
  </div>;
}
