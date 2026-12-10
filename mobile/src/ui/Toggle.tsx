import { Switch } from 'react-native';

import { colors } from '../theme';

/**
 * On/off switch in the theme colours. The white thumb's position carries the state (8.85:1 on a
 * card); the ember track when on is the second cue. The label is the accessible name.
 */
export function Toggle({
  label,
  value,
  onValueChange,
  disabled = false,
  testID,
}: {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Switch
      accessibilityLabel={label}
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      trackColor={{ false: colors.borderStrong, true: colors.primary }}
      thumbColor={colors.textPrimary}
      ios_backgroundColor={colors.borderStrong}
      {...(testID === undefined ? {} : { testID })}
    />
  );
}
