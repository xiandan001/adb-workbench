import { memo, useLayoutEffect, useRef, useState } from 'react';
import DeviceCard from './DeviceCard';

const Card = memo(DeviceCard);

// The slot is keyed by device ID. Bind its fixed set of actions once, while
// keeping the last committed device, paths and permission checks up to date.
export default function DeviceCardSlot(props) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const [actions] = useState(() => Object.fromEntries(
    Object.keys(props).filter(key => key.startsWith('on') && typeof props[key] === 'function')
      .map(key => [key, (...args) => latest.current[key](...args)])
  ));
  return <Card {...props} {...actions} />;
}
