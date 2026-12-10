import { Box, Text } from "ink";
import { C } from "../theme.js";
import { truncate } from "../util.js";

export type MenuItem = {
  id: string;
  label: string;
  hint: string;
  icon: string;
  disabled?: boolean;
};

export function Menu({
  items,
  selected,
  width,
}: {
  items: MenuItem[];
  selected: number;
  width: number;
}) {
  return (
    <Box flexDirection="column">
      {items.map((item, index) => {
        const active = index === selected;
        const color = item.disabled ? C.dim : active ? C.cyan : C.muted;
        return (
          <Box key={item.id} flexDirection="row">
            <Text color={active ? C.cyan : C.dim}>{active ? "▸ " : "  "}</Text>
            <Box width={3}>
              <Text color={color}>{item.icon}</Text>
            </Box>
            <Box width={Math.max(12, Math.min(18, Math.floor(width * 0.25)))}>
              <Text color={active ? C.text : color} bold={active}>
                {item.label}
              </Text>
            </Box>
            <Text color={C.dim}>
              {truncate(item.hint, Math.max(10, width - 34))}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
