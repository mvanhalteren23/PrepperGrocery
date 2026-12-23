// The web build is a development preview without a camera: type a number or choose a photo instead.
import { View } from "react-native";
import { Body } from "./ui";

export function CameraBox(_props: { mode: "barcode" | "photo"; paused?: boolean; onBarcode?: (data: string, type: string) => void; onPhoto?: (uri: string) => void }) {
  return (
    <View style={{ height: 160, borderRadius: 14, backgroundColor: "#222", alignItems: "center", justifyContent: "center" }}>
      <Body style={{ color: "#ddd" }}>Camera (phone only)</Body>
    </View>
  );
}
