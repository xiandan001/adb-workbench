import {Activity} from 'lucide-react';

// The caller owns timing, units, and actions. Null is indeterminate, not 0%.
export default function ProgressCard({title,stage,percent,precision=0,children,phase,label,valueText}){
  const value=Number.isFinite(percent)?Math.min(100,Math.max(0,percent)):undefined;
  return <div className="wb-progress">
    <span className="wb-progress-icon" aria-hidden="true"><Activity/></span>
    <div className="wb-progress-body">
      <div className="wb-progress-caption">
        <strong>{title}</strong>
        {stage&&<span role="status">{stage}</span>}
        {value!=null&&<b aria-hidden="true">{valueText??(value.toFixed(precision)+'%')}</b>}
      </div>
      <div className="wb-meter" role="progressbar" aria-label={label||(stage?title+' · '+stage:title)} aria-valuetext={valueText}
        aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
        <span key={phase} style={value==null?undefined:{transform:'scaleX('+value/100+')'}}/>
      </div>
    </div>
    {children}
  </div>;
}
