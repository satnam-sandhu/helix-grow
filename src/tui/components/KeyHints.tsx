import { Text } from "ink";
import { C } from "../theme.js";

export function KeyHints({ hints }: { hints: string }) {
  return (
    <Text>
      <Text color={C.dim}>│ </Text>
      <Text dimColor>{hints}</Text>
    </Text>
  );
}
