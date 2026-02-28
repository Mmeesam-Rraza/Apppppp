import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, Alert, Vibration, StatusBar, SafeAreaView,
  Animated, Platform
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import * as BackgroundFetch from 'expo-background-fetch';
import * as TaskManager from 'expo-task-manager';

// ─── Colors ───────────────────────────────────────────
const C = {
  bg: '#0a0a0f',
  surface: '#13131f',
  surface2: '#1c1c2e',
  accent: '#00ff9d',
  pink: '#ff3cac',
  text: '#e8e8f0',
  muted: '#5a5a7a',
  border: '#2a2a3e',
  warn: '#ffb800',
  danger: '#ff4757',
};

// ─── Background Task Name ─────────────────────────────
const BG_TASK = 'WEBWATCH_BG_FETCH';

// ─── Notification Setup ───────────────────────────────
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

// ─── Background Task Definition ───────────────────────
TaskManager.defineTask(BG_TASK, async () => {
  try {
    const stored = await AsyncStorage.getItem('monitors');
    if (!stored) return BackgroundFetch.BackgroundFetchResult.NoData;

    const monitors = JSON.parse(stored);
    let changed = false;

    for (let m of monitors) {
      if (!m.active) continue;
      try {
        const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(m.url)}`;
        const res = await fetch(proxyUrl, { cache: 'no-store' });
        const data = await res.json();
        const content = data.contents || '';
        const hash = simpleHash(content);

        if (m.lastHash && m.lastHash !== hash) {
          changed = true;
          await Notifications.scheduleNotificationAsync({
            content: {
              title: '⚡ WebWatch Alert!',
              body: `Change detected on: ${m.url}`,
              sound: true,
            },
            trigger: null,
          });
          m.lastHash = hash;
          m.changes = (m.changes || 0) + 1;
          m.lastChanged = new Date().toISOString();
        } else if (!m.lastHash) {
          m.lastHash = hash;
        }
        m.lastChecked = new Date().toISOString();
      } catch (e) {}
    }

    await AsyncStorage.setItem('monitors', JSON.stringify(monitors));
    return changed
      ? BackgroundFetch.BackgroundFetchResult.NewData
      : BackgroundFetch.BackgroundFetchResult.NoData;
  } catch (e) {
    return BackgroundFetch.BackgroundFetchResult.Failed;
  }
});

// ─── Helper: Simple Hash ──────────────────────────────
function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < Math.min(str.length, 5000); i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString(36);
}

function timeAgo(iso) {
  if (!iso) return 'Never';
  const diff = Math.floor((Date.now() - new Date(iso)) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
  return `${Math.floor(diff/3600)}h ago`;
}

// ─── Main App ─────────────────────────────────────────
export default function App() {
  const [monitors, setMonitors] = useState([]);
  const [url, setUrl] = useState('');
  const [interval, setIntervalVal] = useState('5');
  const [logs, setLogs] = useState([]);
  const [checking, setChecking] = useState({});
  const [tab, setTab] = useState('monitors'); // monitors | logs
  const intervalRefs = useRef({});
  const pulseAnim = useRef(new Animated.Value(1)).current;

  // ─── Init ─────────────────────────────────────────
  useEffect(() => {
    requestNotificationPermission();
    loadMonitors();
    registerBgTask();

    // Pulse animation
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.3, duration: 800, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  const requestNotificationPermission = async () => {
    if (!Device.isDevice) return;
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Needed', 'Notifications ke liye permission chahiye. Settings mein jaakar allow karein.');
    }
  };

  const registerBgTask = async () => {
    try {
      await BackgroundFetch.registerTaskAsync(BG_TASK, {
        minimumInterval: 15 * 60, // 15 min minimum (OS restriction)
        stopOnTerminate: false,
        startOnBoot: true,
      });
    } catch (e) {}
  };

  const loadMonitors = async () => {
    try {
      const stored = await AsyncStorage.getItem('monitors');
      if (stored) {
        const m = JSON.parse(stored);
        setMonitors(m);
        m.filter(x => x.active).forEach(x => startIntervalCheck(x));
      }
      const storedLogs = await AsyncStorage.getItem('logs');
      if (storedLogs) setLogs(JSON.parse(storedLogs));
    } catch (e) {}
  };

  const saveMonitors = async (m) => {
    await AsyncStorage.setItem('monitors', JSON.stringify(m));
  };

  const addLog = useCallback(async (msg, type = 'info', monitorId = null) => {
    const entry = {
      id: Date.now().toString(),
      msg,
      type,
      monitorId,
      time: new Date().toISOString(),
    };
    setLogs(prev => {
      const updated = [entry, ...prev].slice(0, 100);
      AsyncStorage.setItem('logs', JSON.stringify(updated));
      return updated;
    });
  }, []);

  // ─── Check One Site ───────────────────────────────
  const checkSite = useCallback(async (monitor) => {
    setChecking(prev => ({ ...prev, [monitor.id]: true }));
    try {
      const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(monitor.url)}`;
      const res = await fetch(proxyUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const content = data.contents || '';
      const hash = simpleHash(content);

      setMonitors(prev => {
        const updated = prev.map(m => {
          if (m.id !== monitor.id) return m;
          const isFirst = !m.lastHash;
          const changed = !isFirst && m.lastHash !== hash;

          if (changed) {
            // Send notification
            Notifications.scheduleNotificationAsync({
              content: {
                title: '⚡ WebWatch — Change Detected!',
                body: `Tabdeeli aayi: ${m.url}`,
                sound: true,
                vibrate: [0, 250, 250, 250],
              },
              trigger: null,
            });
            Vibration.vibrate([0, 300, 200, 300]);
            addLog(`CHANGE: ${m.url}`, 'change', m.id);
          } else if (isFirst) {
            addLog(`Baseline set: ${m.url}`, 'info', m.id);
          } else {
            addLog(`No change: ${m.url}`, 'ok', m.id);
          }

          return {
            ...m,
            lastHash: hash,
            lastChecked: new Date().toISOString(),
            changes: changed ? (m.changes || 0) + 1 : (m.changes || 0),
            lastChanged: changed ? new Date().toISOString() : m.lastChanged,
          };
        });
        saveMonitors(updated);
        return updated;
      });
    } catch (e) {
      addLog(`Error: ${monitor.url} — ${e.message}`, 'error', monitor.id);
    }
    setChecking(prev => ({ ...prev, [monitor.id]: false }));
  }, [addLog]);

  // ─── Start Interval ───────────────────────────────
  const startIntervalCheck = useCallback((monitor) => {
    if (intervalRefs.current[monitor.id]) {
      clearInterval(intervalRefs.current[monitor.id]);
    }
    checkSite(monitor);
    intervalRefs.current[monitor.id] = setInterval(() => {
      checkSite(monitor);
    }, monitor.intervalMin * 60 * 1000);
  }, [checkSite]);

  const stopIntervalCheck = (id) => {
    clearInterval(intervalRefs.current[id]);
    delete intervalRefs.current[id];
  };

  // ─── Add Monitor ──────────────────────────────────
  const addMonitor = () => {
    if (!url.trim() || !url.startsWith('http')) {
      Alert.alert('Error', 'Valid URL daalein (https:// se shuru ho)');
      return;
    }
    const newMonitor = {
      id: Date.now().toString(),
      url: url.trim(),
      intervalMin: parseInt(interval) || 5,
      active: true,
      lastHash: null,
      lastChecked: null,
      lastChanged: null,
      changes: 0,
    };
    const updated = [...monitors, newMonitor];
    setMonitors(updated);
    saveMonitors(updated);
    setUrl('');
    addLog(`Monitor add kiya: ${newMonitor.url}`, 'info');
    startIntervalCheck(newMonitor);
  };

  // ─── Toggle Monitor ───────────────────────────────
  const toggleMonitor = (id) => {
    setMonitors(prev => {
      const updated = prev.map(m => {
        if (m.id !== id) return m;
        const newActive = !m.active;
        if (newActive) startIntervalCheck(m);
        else stopIntervalCheck(id);
        return { ...m, active: newActive };
      });
      saveMonitors(updated);
      return updated;
    });
  };

  // ─── Delete Monitor ───────────────────────────────
  const deleteMonitor = (id) => {
    Alert.alert('Delete?', 'Yeh monitor delete karna chahte hain?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: () => {
          stopIntervalCheck(id);
          setMonitors(prev => {
            const updated = prev.filter(m => m.id !== id);
            saveMonitors(updated);
            return updated;
          });
        }
      }
    ]);
  };

  // ─── Render ───────────────────────────────────────
  const activeCount = monitors.filter(m => m.active).length;
  const totalChanges = monitors.reduce((a, m) => a + (m.changes || 0), 0);

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="light-content" backgroundColor={C.bg} />

      {/* Header */}
      <View style={s.header}>
        <Text style={s.logo}>⟡ WebWatch</Text>
        <Text style={s.tagline}>Page Change Monitor</Text>
      </View>

      {/* Stats Row */}
      <View style={s.statsRow}>
        <View style={s.statBox}>
          <Text style={[s.statNum, { color: C.accent }]}>{activeCount}</Text>
          <Text style={s.statLabel}>Active</Text>
        </View>
        <View style={s.statBox}>
          <Text style={[s.statNum, { color: C.pink }]}>{totalChanges}</Text>
          <Text style={s.statLabel}>Changes</Text>
        </View>
        <View style={s.statBox}>
          <Text style={[s.statNum, { color: C.text }]}>{monitors.length}</Text>
          <Text style={s.statLabel}>Monitors</Text>
        </View>
      </View>

      {/* Add Monitor */}
      <View style={s.addCard}>
        <Text style={s.cardTitle}>NEW MONITOR</Text>
        <TextInput
          style={s.input}
          placeholder="https://example.com"
          placeholderTextColor={C.muted}
          value={url}
          onChangeText={setUrl}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
          <TextInput
            style={[s.input, { flex: 1 }]}
            placeholder="Minutes (e.g. 5)"
            placeholderTextColor={C.muted}
            value={interval}
            onChangeText={setIntervalVal}
            keyboardType="numeric"
          />
          <TouchableOpacity style={s.addBtn} onPress={addMonitor}>
            <Text style={s.addBtnText}>+ ADD</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Tabs */}
      <View style={s.tabRow}>
        <TouchableOpacity
          style={[s.tab, tab === 'monitors' && s.tabActive]}
          onPress={() => setTab('monitors')}
        >
          <Text style={[s.tabText, tab === 'monitors' && { color: C.accent }]}>
            Monitors ({monitors.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[s.tab, tab === 'logs' && s.tabActive]}
          onPress={() => setTab('logs')}
        >
          <Text style={[s.tabText, tab === 'logs' && { color: C.accent }]}>
            Logs ({logs.length})
          </Text>
        </TouchableOpacity>
      </View>

      {/* Content */}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16 }}>
        {tab === 'monitors' && (
          monitors.length === 0
            ? <View style={s.empty}><Text style={s.emptyText}>Koi monitor nahi.{'\n'}Upar URL daal kar ADD karein.</Text></View>
            : monitors.map(m => (
              <View key={m.id} style={s.monitorCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
                  <Animated.View style={[
                    s.dot,
                    { backgroundColor: m.active ? C.accent : C.muted },
                    m.active && { transform: [{ scale: pulseAnim }] }
                  ]} />
                  <Text style={s.monitorUrl} numberOfLines={1}>{m.url}</Text>
                </View>

                <View style={s.monitorMeta}>
                  <Text style={s.metaText}>⏱ {m.intervalMin}min</Text>
                  <Text style={s.metaText}>🔄 {timeAgo(m.lastChecked)}</Text>
                  <Text style={[s.metaText, { color: C.pink }]}>⚡ {m.changes || 0} changes</Text>
                </View>

                {checking[m.id] && (
                  <Text style={{ color: C.warn, fontSize: 11, marginTop: 4, fontFamily: 'monospace' }}>
                    Checking...
                  </Text>
                )}

                <View style={s.monitorBtns}>
                  <TouchableOpacity
                    style={[s.miniBtn, { borderColor: m.active ? C.danger : C.accent }]}
                    onPress={() => toggleMonitor(m.id)}
                  >
                    <Text style={{ color: m.active ? C.danger : C.accent, fontSize: 12, fontWeight: '700' }}>
                      {m.active ? '■ STOP' : '▶ START'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.miniBtn, { borderColor: C.accent }]}
                    onPress={() => checkSite(m)}
                  >
                    <Text style={{ color: C.accent, fontSize: 12, fontWeight: '700' }}>↻ CHECK NOW</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.miniBtn, { borderColor: C.danger }]}
                    onPress={() => deleteMonitor(m.id)}
                  >
                    <Text style={{ color: C.danger, fontSize: 12, fontWeight: '700' }}>✕</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
        )}

        {tab === 'logs' && (
          logs.length === 0
            ? <View style={s.empty}><Text style={s.emptyText}>Koi log nahi abhi tak.</Text></View>
            : logs.map(log => (
              <View key={log.id} style={[s.logEntry, {
                borderLeftColor: log.type === 'change' ? C.pink : log.type === 'error' ? C.danger : C.accent
              }]}>
                <Text style={s.logTime}>{new Date(log.time).toLocaleTimeString()}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={[s.badge, {
                    backgroundColor: log.type === 'change' ? C.pink : log.type === 'error' ? C.danger : log.type === 'ok' ? C.accent : C.warn
                  }]}>
                    <Text style={{ color: log.type === 'ok' ? '#000' : '#fff', fontSize: 9, fontWeight: '700' }}>
                      {log.type === 'change' ? '⚡ CHANGE' : log.type === 'error' ? '✗ ERROR' : log.type === 'ok' ? '✓ OK' : 'INFO'}
                    </Text>
                  </View>
                  <Text style={s.logMsg} numberOfLines={2}>{log.msg}</Text>
                </View>
              </View>
            ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { alignItems: 'center', paddingTop: 20, paddingBottom: 12 },
  logo: { fontSize: 28, fontWeight: '800', color: C.accent, letterSpacing: -1 },
  tagline: { fontSize: 11, color: C.muted, letterSpacing: 3, textTransform: 'uppercase', marginTop: 4 },

  statsRow: { flexDirection: 'row', margin: 16, gap: 10 },
  statBox: {
    flex: 1, backgroundColor: C.surface, borderRadius: 12,
    padding: 16, alignItems: 'center', borderWidth: 1, borderColor: C.border
  },
  statNum: { fontSize: 28, fontWeight: '800', lineHeight: 32 },
  statLabel: { fontSize: 10, color: C.muted, letterSpacing: 1, textTransform: 'uppercase', marginTop: 2 },

  addCard: {
    backgroundColor: C.surface, marginHorizontal: 16, marginBottom: 12,
    borderRadius: 14, padding: 16, borderWidth: 1, borderColor: C.border
  },
  cardTitle: { fontSize: 10, color: C.muted, letterSpacing: 3, marginBottom: 10 },
  input: {
    backgroundColor: C.surface2, borderRadius: 10, borderWidth: 1,
    borderColor: C.border, color: C.text, padding: 12, fontSize: 13,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace'
  },
  addBtn: {
    backgroundColor: C.accent, borderRadius: 10, paddingHorizontal: 20,
    justifyContent: 'center', alignItems: 'center'
  },
  addBtnText: { color: '#000', fontWeight: '800', fontSize: 13, letterSpacing: 1 },

  tabRow: {
    flexDirection: 'row', marginHorizontal: 16, marginBottom: 4,
    backgroundColor: C.surface, borderRadius: 12, padding: 4,
    borderWidth: 1, borderColor: C.border
  },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 8 },
  tabActive: { backgroundColor: C.surface2 },
  tabText: { color: C.muted, fontWeight: '700', fontSize: 13 },

  monitorCard: {
    backgroundColor: C.surface, borderRadius: 14, padding: 16,
    marginBottom: 12, borderWidth: 1, borderColor: C.border
  },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 10 },
  monitorUrl: { flex: 1, color: C.accent, fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' },
  monitorMeta: { flexDirection: 'row', gap: 12, marginBottom: 10 },
  metaText: { fontSize: 11, color: C.muted, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' },
  monitorBtns: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  miniBtn: {
    borderWidth: 1, borderRadius: 8, paddingHorizontal: 12,
    paddingVertical: 6, alignItems: 'center'
  },

  logEntry: {
    backgroundColor: C.surface, borderRadius: 10, padding: 12,
    marginBottom: 8, borderLeftWidth: 3
  },
  logTime: { color: C.muted, fontSize: 10, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', marginBottom: 4 },
  logMsg: { color: C.text, fontSize: 12, flex: 1, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' },
  badge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },

  empty: { alignItems: 'center', paddingTop: 60 },
  emptyText: { color: C.muted, fontSize: 14, textAlign: 'center', lineHeight: 24, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' },
});
