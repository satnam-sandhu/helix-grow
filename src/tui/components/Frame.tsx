import { Box } from "ink";
import type { ReactNode } from "react";

/**
 * Full-height screen frame: content takes the available rows and the footer
 * sits on the bottom line. This keeps the TUI from hugging the top of a tall
 * terminal.
 */
export function Frame({
  rows,
  children,
  footer,
}: {
  rows: number;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <Box flexDirection="column" height={Math.max(1, rows)} paddingX={1}>
      <Box flexDirection="column" flexGrow={1}>
        {children}
      </Box>
      <Box flexShrink={0}>{footer}</Box>
    </Box>
  );
}
