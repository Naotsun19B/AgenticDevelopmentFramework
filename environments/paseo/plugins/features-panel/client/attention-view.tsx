import { useTranslation } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import { featureDisplayName } from '../shared/vendored-modules/feature-names/display.js';
import { ExpandableItem, Notice, Pill } from './common-parts';
import type { AttentionRow } from './feature-queries';
import { usePanelServices } from './panel-context';
import { messages } from './translations';

/** The message that names each reason a row waits for a person. */
const ATTENTION_REASON_KEYS = {
  held: 'attention.onHold',
  fail: 'attention.fail',
  manual: 'attention.manualCheck',
} as const;

/** Props of {@link AttentionView}. */
export interface AttentionViewProps {
  /** The rows waiting for a person, grouped by feature in feature order. */
  rows: readonly AttentionRow[];
}

/** The 要確認 view: every held decision and failing, manual or held item, by feature. */
export function AttentionView({ rows }: AttentionViewProps): ReactElement {
  const { styles } = usePanelServices();
  const { t } = useTranslation(messages);
  if (rows.length === 0) {
    return <Notice text={t('attention.nothingWaiting')} />;
  }

  const byFeature = new Map<string, AttentionRow[]>();
  for (const row of rows) {
    const featureRows = byFeature.get(row.feature) ?? [];
    featureRows.push(row);
    byFeature.set(row.feature, featureRows);
  }
  return (
    <>
      {Array.from(byFeature, ([feature, featureRows]) => (
        <View key={feature} style={styles.card}>
          <Text style={styles.cardTitle}>{featureDisplayName(feature)}</Text>
          {featureRows.map((row) => (
            <ExpandableItem
              key={row.key}
              itemKey={`attention|${row.key}`}
              identifier={row.identifier}
              text={row.text}
              trailing={<Pill label={t(ATTENTION_REASON_KEYS[row.reason])} tone={row.tone} />}
              detail={row.detail}
              file={row.file}
              line={row.line}
            />
          ))}
        </View>
      ))}
    </>
  );
}
