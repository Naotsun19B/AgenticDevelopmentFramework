import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, Pressable, processColor, Text, View, type GestureResponderEvent } from 'react-native';

import { dark, light } from './syntax';

type Palette = typeof dark | typeof light;

/** Keep content readable when it first opens. The user can still zoom out further. */
const MINIMUM_START_SCALE = 0.55;

/** Follow the brightness of the host's surface, whatever theme it uses. */
export function paletteOf(colors: { surface0: string }): Palette {
  const background = processColor(colors.surface0);
  return (typeof background === 'number' && ((background >> 8) & 255) > 135 ? light : dark);
}

/** Join each neighbor to the focused definition, in canvas coordinates. */
export function Connection({ x, from, to, active, paint, color = paint.accent }: {
  x: number;
  from: number;
  to: number;
  active: boolean;
  paint: Palette;
  color?: string;
}): ReactElement {
  const weight = (active ? 3 : 1.6);
  const opacity = (active ? 1 : 0.65);
  if (Platform.OS === 'web') {
    const path = 'M0 ' + from + ' C32 ' + from + ' 32 ' + to + ' 62 ' + to + ' m-6 -4 l6 4 -6 4';
    return (
      <svg width={64} height={Math.max(from, to) + 6}
        style={{ position: 'absolute', left: x, top: 0, pointerEvents: 'none', opacity }}>
        <path d={path} stroke={color} strokeWidth={weight} fill="none" />
      </svg>
    );
  }

  // Native hosts have no SVG dependency. Join two rounded elbows at the midpoint.
  const down = from < to;
  const height = Math.abs(to - from) / 2;
  const radius = Math.min(24, height);
  const start = (down ? { borderTopWidth: weight, borderTopRightRadius: radius } :
    { borderBottomWidth: weight, borderBottomRightRadius: radius });
  const end = (down ? { borderBottomWidth: weight, borderBottomLeftRadius: radius } :
    { borderTopWidth: weight, borderTopLeftRadius: radius });

  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: x, top: Math.min(from, to) - weight / 2, opacity }}>
      <View style={{ position: 'absolute', width: 33, height: height + weight, borderColor: color,
        top: (down ? 0 : height), borderRightWidth: weight, ...start }} />
      <View style={{ position: 'absolute', left: 33 - weight, width: 29 + weight, height: height + weight,
        top: (down ? height : 0), borderColor: color, borderLeftWidth: weight, ...end }} />
      <View style={{ position: 'absolute', left: 54, top: to - Math.min(from, to) - 4 + weight / 2,
        width: 8, height: 8, borderRightWidth: weight, borderTopWidth: weight,
        borderColor: color, transform: [{ rotate: '45deg' }] }} />
    </View>
  );
}

function gesture(event: GestureResponderEvent) {
  const [a, b] = event.nativeEvent.touches ?? [];
  return {
    x: a?.pageX ?? event.nativeEvent.pageX,
    y: a?.pageY ?? event.nativeEvent.pageY,
    distance: (b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0),
  };
}

/** Pan relative to the center so resizes and fit never leave the canvas out of reach. */
export function Canvas({ width, height, paint, zoomLabel, startsAtTop = false, children }: {
  width: number;
  height: number;
  paint: Palette;
  // Text of the button that shows the whole canvas.
  zoomLabel: string;

  // Fit the width and show the first rows, instead of centering at 100%.
  startsAtTop?: boolean;
  children: ReactNode;
}): ReactElement {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState({ x: 0, y: 0, scale: 1 });
  const start = useRef({ x: 0, y: 0, distance: 0, camera });
  const fit = Math.min(1, size.width / width, size.height / height) || 1;
  const clamp = (value: number, range: number) => Math.max(-range, Math.min(range, value));
  function move(x: number, y: number, zoom: number): void {
    const scale = Math.max(Math.min(fit, 0.4), Math.min(2, zoom));
    setCamera({
      x: clamp(x, Math.max(0, (width * scale - size.width) / 2)),
      y: clamp(y, Math.max(0, (height * scale - size.height) / 2)),
      scale,
    });
  }

  function resize(next: { width: number; height: number }): void {
    setSize(next);
    if (!startsAtTop || size.width || !next.width) {
      return;
    }

    const scale = Math.max(MINIMUM_START_SCALE, Math.min(1, next.width / width));
    setCamera({
      x: Math.max(0, (width * scale - next.width) / 2),
      y: Math.max(0, (height * scale - next.height) / 2),
      scale,
    });
  }

  function control(label: string, zoom: number, reset = false): ReactElement {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={label}
        onPress={() => move(reset ? 0 : camera.x, reset ? 0 : camera.y, zoom)}
        style={{ paddingHorizontal: 10, minHeight: 32, justifyContent: 'center' }}>
        <Text style={{ color: paint.textPrimary, fontSize: 13 }}>{label}</Text>
      </Pressable>
    );
  }

  const gestures = (Platform.OS === 'web' ? { touchAction: 'none' } : {});
  const web = (Platform.OS === 'web' ? {
    onWheel(event: React.WheelEvent) {
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        move(camera.x, camera.y, camera.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
      } else {
        move(camera.x - event.deltaX, camera.y - event.deltaY, camera.scale);
      }
    },
  } : {});

  return (
    <View style={{ flex: 1, overflow: 'hidden', backgroundColor: paint.bgCanvas }}
      onLayout={(event) => resize(event.nativeEvent.layout)}>
      <View {...web} style={{ flex: 1, ...gestures }}
        onStartShouldSetResponderCapture={(event) => {
          start.current = { ...gesture(event), camera };
          return event.nativeEvent.touches?.length > 1;
        }}
        onMoveShouldSetResponderCapture={(event) => {
          const next = gesture(event);
          return Boolean(next.distance) || Math.hypot(next.x - start.current.x, next.y - start.current.y) > 5;
        }}
        onResponderMove={(event) => {
          const initial = start.current;
          const next = gesture(event);
          if (!!initial.distance !== !!next.distance) {
            start.current = { ...next, camera };
            return;
          }

          move(
            initial.camera.x + next.x - initial.x,
            initial.camera.y + next.y - initial.y,
            initial.camera.scale * (initial.distance ? next.distance / initial.distance : 1),
          );
        }}>
        {Platform.OS === 'web' && (
          <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundSize: '16px 16px',
            backgroundImage: 'radial-gradient(' + paint.borderStrong + ' 1px, transparent 1px)' }} />
        )}
        <View style={{ position: 'absolute', width, height, left: (size.width - width) / 2 + camera.x,
          top: (size.height - height) / 2 + camera.y, transform: [{ scale: camera.scale }] }}>
          {children}
        </View>
      </View>
      <View style={{ position: 'absolute', right: 6, bottom: 5, flexDirection: 'row', borderRadius: 8,
        backgroundColor: paint.bgRaised, borderWidth: 1, borderColor: paint.borderStrong }}>
        {control('−', camera.scale / 1.2)}
        {control(Math.round(camera.scale * 100) + '%', 1, true)}
        {control('+', camera.scale * 1.2)}
        {control(zoomLabel, fit, true)}
      </View>
    </View>
  );
}
