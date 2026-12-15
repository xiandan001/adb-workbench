import { useEffect, useState } from 'react';
import { Check, MousePointer2 } from 'lucide-react';
import { tr, useLocale } from '../shared/i18n.js';
import { CURSOR_SIZE, cursorArtwork } from '../../electron/cursor-artwork.js';
import { readCursor, saveCursor, watchCursor } from '../../electron/ui-cursor.js';
import './CursorPreferences.css';

export default function CursorPreferences({ theme }) {
  useLocale();
  const [selected, setSelected] = useState(readCursor);
  const [failed, setFailed] = useState(false);
  useEffect(() => watchCursor(() => {
    setSelected(readCursor());
    setFailed(false);
  }), []);

  const groups = [
    [tr('简约'), [['jade', tr('薄荷')], ['lilac', tr('暮紫')], ['amber', tr('琥珀')]]],
    [tr('可爱'), [['cat', tr('奶糖猫')], ['bunny', tr('桃桃兔')], ['paw', tr('草莓爪')]]],
    [tr('科技'), [['prism', tr('冰棱')], ['orbit', tr('星轨')], ['circuit', tr('脉冲')]]],
    [tr('酷飒'), [['blade', tr('黑曜')], ['racer', tr('赤焰')], ['comet', tr('彗星')]]],
  ];

  const option = ([id, name]) => {
    const art = cursorArtwork(id);
    return <button type="button" key={id} data-cursor-id={id} className="cursor-choice"
      aria-pressed={selected === id}
      style={art ? {
        '--preview-pointer': art.arrowCss, '--preview-action': art.handCss,
        '--preview-text': art.textCss, '--preview-disabled': art.disabledCss
      } : undefined}
      onClick={() => {
        try { saveCursor(id); } catch { setFailed(true); }
      }}>
      {art ? <span className="cursor-choice-pair" aria-hidden="true">
        <img src={art.arrow} width={CURSOR_SIZE} height={CURSOR_SIZE} alt="" draggable={false} />
        <img data-cursor-action="" src={art.hand} width={CURSOR_SIZE} height={CURSOR_SIZE} alt="" draggable={false} />
        <img data-cursor-text="" src={art.text} width={CURSOR_SIZE} height={CURSOR_SIZE} alt="" draggable={false} />
        <img data-cursor-disabled="" src={art.disabled} width={CURSOR_SIZE} height={CURSOR_SIZE} alt="" draggable={false} />
      </span> : <MousePointer2 size={16} />}
      <span>{name}</span>
      {selected === id && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
    </button>;
  };

  return <section data-cursor-picker="" id="settings-cursor" tabIndex={-1} aria-label={tr('鼠标指针')}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-medium"><MousePointer2 size={16} className={theme.textMuted} />{tr('鼠标指针')}</h3>
      {option(['system', tr('电脑默认')])}
    </div>
    <p className={`mt-1 text-xs leading-5 ${theme.textMuted}`}>{tr('从左到右：普通、点击、文本输入、禁用。悬停预览，点击应用，仅在卓控台内生效。')}</p>
    {groups.map(([label, items]) => <div key={items[0][0]} role="group" aria-label={label} className="cursor-choice-row">
      <span className={`text-xs font-medium ${theme.textMuted}`}>{label}</span>
      {items.map(option)}
    </div>)}
    {failed && <p role="alert" className="mt-2 text-xs text-red-500">{tr('指针设置保存失败，请重试。')}</p>}
  </section>;
}
