import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActionSheetIOS,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { requireNativeModule } from 'expo';
import * as Sharing from 'expo-sharing';
import { useLocale } from '../../i18n/locale';
import { ImagePreview } from './ImagePreview';
import { imageBytes, withImageFile, type ChatImageSource } from './image-file';

export const ImageReferenceContext = createContext<
  ((image: ChatImageSource) => Promise<boolean>) | undefined
>(undefined);

export const ImageVisibilityContext = createContext<((open: boolean) => void) | undefined>(
  undefined,
);

type ImageAction = { label: string; run(): void };

export function ChatImage({
  image,
  children,
  style,
}: {
  image: ChatImageSource;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useLocale();
  const reference = useContext(ImageReferenceContext);
  const [open, setOpen] = useState(false);
  const resetZoom = useRef<(() => boolean) | null>(null);
  const closePreview = () => {
    // Let iOS restore its transform before Fabric recycles this scroll view.
    if (resetZoom.current?.()) requestAnimationFrame(() => setOpen(false));
    else setOpen(false);
  };
  const visibility = useContext(ImageVisibilityContext);
  useLayoutEffect(() => {
    if (!open) return;
    visibility?.(true);
    return () => visibility?.(false);
  }, [open, visibility]);
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async (source: ChatImageSource) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const photos = requireNativeModule<{
        saveImage(base64: string): Promise<'denied' | 'saved'>;
      }>('HhPhotos');
      const result = await photos.saveImage(imageBytes(source).base64);
      if (result === 'denied') {
        Alert.alert(t('chat.saveImage'), t('chat.imageSaveDenied'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.openSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else {
        Alert.alert(t('chat.imageSaved'));
      }
    } catch {
      Alert.alert(t('chat.imageSaveFailed'));
    } finally {
      busy.current = false;
    }
  };

  const share = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      await withImageFile(image, (file) =>
        Sharing.shareAsync(file.uri, { dialogTitle: image.label }),
      );
    } catch {
      Alert.alert(t('chat.imageShareFailed'));
    } finally {
      busy.current = false;
    }
  };

  const actions: ImageAction[] = [];
  if (Platform.OS === 'ios')
    actions.push({ label: t('chat.saveImage'), run: () => void save(image) });
  if (reference) {
    actions.push({
      label: t('chat.referenceImage'),
      run: () => {
        closePreview();
        void reference(image);
      },
    });
  }
  const menu = () => {
    const items = [...actions, { label: t('chat.artifactShare'), run: share }];
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...items.map((item) => item.label), t('common.cancel')],
          cancelButtonIndex: items.length,
        },
        (index) => {
          if (mounted.current) items[index]?.run();
        },
      );
    } else {
      Alert.alert(image.label, undefined, [
        ...items.map((item) => ({ text: item.label, onPress: item.run })),
        { text: t('common.cancel'), style: 'cancel' },
      ]);
    }
  };

  return (
    <>
      <Pressable
        style={style}
        accessibilityRole="imagebutton"
        accessibilityLabel={image.label}
        onPress={() => setOpen(true)}
        onLongPress={menu}
      >
        {children}
      </Pressable>
      {open ? (
        <Modal animationType="fade" onRequestClose={closePreview}>
          <SafeAreaProvider>
            <ImagePreview
              image={image}
              resetZoom={resetZoom}
              onClose={closePreview}
              onSave={save}
              onReference={reference}
              onShare={share}
              onLongPress={menu}
            />
          </SafeAreaProvider>
        </Modal>
      ) : null}
    </>
  );
}
