import type { PluginHostProps } from '@getpaseo/plugin/client';
import { Icon, WorkspaceRowBadge, type WorkspaceRowBadgeTone } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

interface BadgeProps {
  // Hosts newer than SDK 0.19 expose their scaled text sizes.
  theme: PluginHostProps['theme'] & { fontSize?: { sm: number } };

  // Status icon when the pointer is outside the badge.
  icon: string;

  // Status colour when idle.
  tone: WorkspaceRowBadgeTone;

  // Visible status text in both states.
  label: string;

  // The destination is a local tab or an external link.
  accessibilityRole: 'button' | 'link';

  // Describe the action as well as the current status.
  accessibilityLabel: string;

  // Open the run without selecting the parent workspace row.
  onPress: () => void;
}

/** Match the change request link while preserving the host badge's size and status colours. */
export function WorkspaceActionBadge(props: BadgeProps): ReactElement {
  const [isHovered, setHovered] = useState(false);
  const { theme, icon, tone, label, accessibilityLabel, accessibilityRole, onPress } = props;
  const color = theme.colors.foreground;

  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      style={{ flexShrink: 1, minWidth: 0 }}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPressIn={(event) => event.stopPropagation()}
      onPress={(event) => {
        event.stopPropagation();
        onPress();
      }}
    >
      <View style={{ opacity: (isHovered ? 0 : 1) }}>
        <WorkspaceRowBadge icon={icon} label={label} tone={tone} />
      </View>
      {isHovered && (
        <View
          pointerEvents='none'
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 3,
          }}
        >
          <Icon name='ExternalLink' color={color} size={12} />
          <Text numberOfLines={1} style={{ color, fontSize: theme.fontSize?.sm ?? 12, flexShrink: 1 }}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}
