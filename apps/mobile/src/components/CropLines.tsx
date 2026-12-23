/** Drag two lines to keep only the products on a receipt, leaving out the payment section. */
import { useMemo, useRef, useState } from "react";
import { Image, PanResponder, View, useWindowDimensions } from "react-native";
import type { Photo } from "@/lib/capture/image";
import { useTokens } from "./ui";

const MIN_GAP = 0.05;
const HANDLE = 44;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function CropLines({ photo, top, bottom, onChange }: { photo: Photo; top: number; bottom: number; onChange: (top: number, bottom: number) => void }) {
  const t = useTokens();
  const window = useWindowDimensions();
  const height = Math.min(window.height * 0.55, ((window.width - 32) * photo.height) / photo.width);
  const width = (height * photo.width) / photo.height;
  const shade = { position: "absolute", left: 0, right: 0, backgroundColor: "rgba(0,0,0,0.6)" } as const;
  return (
    <View style={{ width, height, alignSelf: "center", marginVertical: HANDLE / 2 }}>
      <Image source={{ uri: photo.uri }} style={{ width, height }} accessibilityLabel="Your receipt photo" />
      <View pointerEvents="none" style={{ ...shade, top: 0, height: top * height }} />
      <View pointerEvents="none" style={{ ...shade, bottom: 0, height: (1 - bottom) * height }} />
      <Line label="Top of the products" value={top} height={height} color={t.accent} onChange={(v) => onChange(clamp(v, 0, bottom - MIN_GAP), bottom)} />
      <Line label="Bottom of the products" value={bottom} height={height} color={t.accent} onChange={(v) => onChange(top, clamp(v, top + MIN_GAP, 1))} />
    </View>
  );
}

function Line({ label, value, height, color, onChange }: { label: string; value: number; height: number; color: string; onChange: (v: number) => void }) {
  const [dragging, setDragging] = useState(false);
  // The responder is created once, so it reads the latest values from here.
  const latest = useRef({ value, height, onChange });
  latest.current = { value, height, onChange };
  const start = useRef(0);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false, // don't let the page scroll take over
        onPanResponderGrant: () => {
          start.current = latest.current.value;
          setDragging(true);
        },
        onPanResponderMove: (_e, g) => latest.current.onChange(start.current + g.dy / latest.current.height),
        onPanResponderRelease: () => setDragging(false),
        onPanResponderTerminate: () => setDragging(false),
      }),
    [],
  );
  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onChange(value + (e.nativeEvent.actionName === "increment" ? 0.05 : -0.05))}
      style={{ position: "absolute", left: -16, right: -16, top: value * height - HANDLE / 2, height: HANDLE, justifyContent: "center" }}
    >
      <View style={{ height: dragging ? 5 : 3, backgroundColor: color }} />
      <View style={{ position: "absolute", right: 0, width: 32, height: 32, borderRadius: 16, backgroundColor: color, borderWidth: 3, borderColor: "#fff" }} />
    </View>
  );
}
