// React Native exposes its components through lazy getters, so the first test in a file that
// renders a Modal, TextInput or list pays to load and transform them inside its own timeout
// (about 19 s on a cold cache). Touch them here, before any test runs, so that cost lands in
// setup instead and the 15 s per-test limit measures the test itself.
const ReactNative = require('react-native');

for (const name of [
  'ActivityIndicator',
  'FlatList',
  'Modal',
  'Pressable',
  'RefreshControl',
  'ScrollView',
  'Switch',
  'Text',
  'TextInput',
  'View',
]) {
  void ReactNative[name];
}

// The offline read cache (src/lib/offlineCache.ts) uses AsyncStorage: use the library's own mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
