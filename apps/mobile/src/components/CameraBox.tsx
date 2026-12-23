/** Camera for scanning barcodes and photographing receipts. */
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { Linking, View } from "react-native";
import { Body, Button, IconButton } from "./ui";

type Props =
  | { mode: "barcode"; paused?: boolean; onBarcode: (data: string, type: string) => void }
  | { mode: "photo"; paused?: boolean; onPhoto: (uri: string) => void };

export function CameraBox(props: Props) {
  const [permission, request] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [busy, setBusy] = useState(false);
  const camera = useRef<CameraView>(null);

  if (!permission) return <View style={{ height: 320 }} />;
  if (!permission.granted) {
    return (
      <View style={{ gap: 12, paddingVertical: 24 }}>
        <Body>{props.mode === "barcode" ? "Scanning needs the camera. Nothing is recorded or saved." : "Photographing a receipt needs the camera."}</Body>
        {permission.canAskAgain ? <Button label="Allow camera" onPress={() => void request()} /> : <Button label="Open phone settings" onPress={() => void Linking.openSettings()} />}
      </View>
    );
  }
  const take = async () => {
    if (props.mode !== "photo") return;
    setBusy(true);
    try {
      const photo = await camera.current?.takePictureAsync({ quality: 0.9 });
      if (photo) props.onPhoto(photo.uri);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ height: props.mode === "photo" ? 460 : 320, borderRadius: 14, overflow: "hidden", backgroundColor: "#000" }}>
        <CameraView
          ref={camera}
          style={{ flex: 1 }}
          facing="back"
          enableTorch={torch}
          active={!props.paused}
          barcodeScannerSettings={props.mode === "barcode" ? { barcodeTypes: ["upc_a", "upc_e", "ean13", "ean8"] } : undefined}
          onBarcodeScanned={props.mode === "barcode" && !props.paused ? (r) => props.onBarcode(r.data, r.type) : undefined}
        />
        <View style={{ position: "absolute", right: 8, top: 8, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.45)" }}>
          <IconButton icon={torch ? "flashlight" : "flashlight-outline"} label={torch ? "Turn light off" : "Turn light on"} color="#fff" onPress={() => setTorch(!torch)} />
        </View>
      </View>
      {props.mode === "photo" ? <Button label="Take photo" icon="camera" busy={busy} onPress={() => void take()} /> : null}
    </View>
  );
}
