/** Connect Claude: make and turn off personal access tokens (SPEC 3.5). */
import type { ApiToken, TokenScope } from "@pantry/contracts";
import { formatDate } from "@/components/pantry";
import { Body, Button, Card, Checkbox, Divider, EmptyState, ErrorText, Field, Row, Screen, SectionTitle, Sheet, useTokens } from "@/components/ui";
import { useSession } from "@/lib/session";
import { MCP_URL, createToken, listTokens, revokeToken } from "@/lib/tokens";
import { todayIn } from "@pantry/core";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";

const SCOPES: { value: TokenScope; label: string; detail: string }[] = [
  { value: "inventory:read", label: "See what's at home", detail: "Search the pantry, fridge and storage, and what's expiring" },
  { value: "grocery:write", label: "See and add to the grocery list", detail: "You can undo anything it adds. It can't remove or tick off items." },
  { value: "emergency:read", label: "See emergency readiness", detail: "Days of water and food, and what's missing" },
];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function ConnectionsScreen() {
  const { household, session } = useSession();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [turningOff, setTurningOff] = useState<ApiToken | null>(null);
  const [busy, setBusy] = useState(false);
  const householdId = household!.id;
  const today = todayIn();

  const load = useCallback(() => listTokens(householdId).then((t) => (setTokens(t), setError(null)), (e: unknown) => setError(message(e))), [householdId]);
  useEffect(() => void load(), [load]);

  const turnOff = async (token: ApiToken) => {
    setBusy(true);
    await revokeToken(token.id).then(() => setTurningOff(null), (e: unknown) => setError(message(e)));
    setBusy(false);
    await load();
  };

  return (
    <Screen>
      <Body>Claude can answer questions about your pantry and add to the grocery list. Each connection has its own access token, which works like a password.</Body>
      <ErrorText message={error} />
      {tokens?.length === 0 ? <EmptyState icon="link-outline" title="Nothing connected" /> : null}
      {tokens?.length ? (
        <Card>
          {tokens.map((t, i) => (
            <View key={t.id}>
              {i > 0 ? <Divider /> : null}
              <Row style={{ paddingLeft: 16 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Body style={{ fontWeight: "600" }}>{t.label}</Body>
                  <Body small muted>
                    {SCOPES.filter((s) => t.scopes.includes(s.value)).map((s) => s.label).join(" · ")}
                  </Body>
                  <Body small muted>{t.last_used_at ? `Last used ${formatDate(todayIn(undefined, new Date(t.last_used_at)), today)}` : "Not used yet"}</Body>
                </View>
                <Button compact variant="ghost" label="Turn off" hint={t.label} onPress={() => setTurningOff(t)} />
              </Row>
            </View>
          ))}
        </Card>
      ) : null}
      {!tokens && !error ? <Body muted>Loading…</Body> : null}
      <Button label="Add a connection" icon="add" onPress={() => setAdding(true)} />

      {adding ? <AddSheet householdId={householdId} userId={session!.user.id} onClose={() => (setAdding(false), void load())} /> : null}
      <Sheet visible={!!turningOff} onClose={() => setTurningOff(null)} title={`Turn off ${turningOff?.label ?? ""}?`}>
        <Body>Its access token stops working right away and can&apos;t be turned back on. What it already added stays on your list.</Body>
        <Button label="Turn off" variant="danger" busy={busy} onPress={() => void turnOff(turningOff!)} />
        <Button label="Cancel" variant="ghost" onPress={() => setTurningOff(null)} />
      </Sheet>
    </Screen>
  );
}

function AddSheet({ householdId, userId, onClose }: { householdId: string; userId: string; onClose: () => void }) {
  const [label, setLabel] = useState("Claude");
  const [scopes, setScopes] = useState<TokenScope[]>(SCOPES.map((s) => s.value));
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const make = async () => {
    setBusy(true);
    setError(null);
    await createToken({ householdId, userId, label, scopes }).then(setToken, (e: unknown) => setError(message(e)));
    setBusy(false);
  };

  if (token)
    return (
      <Sheet visible onClose={onClose} title="Copy the token now">
        <Body>This is the only time it&apos;s shown. Anyone who has it can use this connection, so don&apos;t post or share it.</Body>
        <CopyBox label="Access token" value={token} />
        <SectionTitle>In Claude Code</SectionTitle>
        <Body>Run this once on your computer, with your token in place of TOKEN:</Body>
        <CopyBox label="Command" value={`claude mcp add --scope user --transport http pantry ${MCP_URL} --header "Authorization: Bearer TOKEN"`} />
        <SectionTitle>In the Claude app</SectionTitle>
        <Body>Add a custom connector with this address, choose No sign-in, and add a request header named authorization with the value “Bearer ”, then your token. If you don&apos;t see Request headers, your account doesn&apos;t have that option yet.</Body>
        <CopyBox label="Address" value={MCP_URL} />
        <Button label="Done" onPress={onClose} />
      </Sheet>
    );

  return (
    <Sheet visible onClose={onClose} title="Add a connection">
      <Field label="Name, shown next to what it adds" value={label} onChangeText={setLabel} maxLength={40} />
      <SectionTitle>What it can do</SectionTitle>
      <Card>
        {SCOPES.map((s, i) => {
          const on = scopes.includes(s.value);
          return (
            <View key={s.value}>
              {i > 0 ? <Divider /> : null}
              <Row>
                <Checkbox checked={on} label={s.label} onToggle={() => setScopes(on ? scopes.filter((x) => x !== s.value) : [...scopes, s.value])} />
                <View style={{ flex: 1 }}>
                  <Body>{s.label}</Body>
                  <Body small muted>{s.detail}</Body>
                </View>
              </Row>
            </View>
          );
        })}
      </Card>
      <ErrorText message={error} />
      <Button label="Make a token" busy={busy} disabled={!label.trim() || scopes.length === 0} onPress={() => void make()} />
    </Sheet>
  );
}

function CopyBox({ label, value }: { label: string; value: string }) {
  const t = useTokens();
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <Text selectable accessibilityLabel={label} style={{ fontFamily: "monospace", fontSize: 14, color: t.text, backgroundColor: t.sunken, borderRadius: 10, padding: 12 }}>
        {value}
      </Text>
      <Button compact variant="secondary" icon={copied ? "checkmark" : "copy-outline"} label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`} onPress={() => void Clipboard.setStringAsync(value).then(() => setCopied(true))} />
    </View>
  );
}
