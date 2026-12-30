import { MapPin, Navigation, Package, Plane, Ship, TrainFront, Truck } from 'lucide-react';
import type { BuiltinShape, ModeDef } from '@conflux/shared';

/** A transport mode has no icon of its own: it is read from the built-in shape of its vehicle. */
export function ShapeIcon({ shape, size = 14 }: { shape: BuiltinShape; size?: number }) {
  switch (shape) {
    case 'ship':
      return <Ship size={size} aria-hidden />;
    case 'plane':
      return <Plane size={size} aria-hidden />;
    case 'train':
      return <TrainFront size={size} aria-hidden />;
    case 'lorry':
    case 'van':
      return <Truck size={size} aria-hidden />;
    case 'box':
      return <Package size={size} aria-hidden />;
    case 'pin':
      return <MapPin size={size} aria-hidden />;
    default:
      return <Navigation size={size} aria-hidden />;
  }
}

export function ModeIcon({ mode, size = 14 }: { mode: ModeDef; size?: number }) {
  return <ShapeIcon shape={mode.appearance.shape} size={size} />;
}
