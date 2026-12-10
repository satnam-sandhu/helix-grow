import { Text } from "ink";
import { C } from "../theme.js";

export function Pill({ label, color = C.muted }: { label: string; color?: string }) {
  return (
    <Text>
      <Text color={color}>●</Text>
      <Text color={color}> {label}</Text>
    </Text>
  );
}

export function Chip({ label, color = C.cyan, active = false }: { label: string; color?: string; active?: boolean }) {
  return active ? (
    <Text backgroundColor={color} color="#04121f" bold>
      {" "}{label}{" "}
    </Text>
  ) : (
    <Text color={C.dim}>{label}</Text>
  );
}
