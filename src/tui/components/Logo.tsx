import { Box, Text } from "ink";
import { C } from "../theme.js";

const LINES = [
  "██╗  ██╗███████╗██╗     ██╗██╗  ██╗",
  "██║  ██║██╔════╝██║     ██║╚██╗██╔╝",
  "███████║█████╗  ██║     ██║ ╚███╔╝",
  "██╔══██║██╔══╝  ██║     ██║ ██╔██╗",
  "██║  ██║███████╗███████╗██║██╔╝ ██╗",
  "╚═╝  ╚═╝╚══════╝╚══════╝╚═╝╚═╝  ╚═╝",
];

const BASE = [C.cyan, C.blue, C.violet, C.pink, C.blue, C.cyan];

export function Logo({
  tick,
  animations,
  width,
}: {
  tick: number;
  animations: boolean;
  width: number;
}) {
  if (width < 34) {
    return <Text bold color={C.cyan}>helix grow</Text>;
  }
  if (width < 52) {
    return (
      <Text bold color={C.cyan}>
        H E L I X <Text color={C.pink}>G R O W</Text>
      </Text>
    );
  }
  return (
    <Box flexDirection="column">
      {LINES.map((line, lineIndex) => {
        const base = BASE[lineIndex] ?? C.cyan;
        const position = animations ? (tick * 2) % (line.length + 16) : -20;
        return (
          <Text key={line}>
            {[...line].map((char, index) => {
              const highlight = animations && Math.abs(index - position) < 4;
              return (
                <Text key={`${lineIndex}-${index}`} color={highlight ? C.highlight : base}>
                  {char}
                </Text>
              );
            })}
          </Text>
        );
      })}
    </Box>
  );
}

export function Banner({ title }: { title: string }) {
  return (
    <Text>
      <Text bold color={C.cyan}>helix grow</Text>
      <Text dimColor> › </Text>
      <Text color={C.text}>{title}</Text>
    </Text>
  );
}
