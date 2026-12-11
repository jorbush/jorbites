import { useTranslation } from 'react-i18next';
import { toast } from 'react-hot-toast';

interface UseShareOptions {
    title?: string;
    url?: string;
}

export type ShareResult = 'native' | 'clipboard' | 'cancelled' | 'failed';

const useShare = () => {
    const { t } = useTranslation();

    const copyToClipboard = async (url?: string): Promise<boolean> => {
        const urlToCopy = url || window.location.href;
        try {
            await navigator.clipboard.writeText(urlToCopy);
            toast.success(t('link_copied'));
            return true;
        } catch (error) {
            console.error('Failed to copy to clipboard:', error);
            toast.error(t('copy_failed') || 'Failed to copy link');
            return false;
        }
    };

    const share = async (options?: UseShareOptions): Promise<ShareResult> => {
        const shareTitle = options?.title || document.title;
        const shareUrl = options?.url || window.location.href;

        if (navigator.share) {
            try {
                await navigator.share({
                    title: shareTitle,
                    url: shareUrl,
                });
                console.log('Successfully shared');
                return 'native';
            } catch (error) {
                // User canceled the share dialog; ignore silently
                if ((error as DOMException)?.name === 'AbortError') {
                    return 'cancelled';
                }
                console.error('Error sharing:', error);
                return 'failed';
            }
        } else {
            const copied = await copyToClipboard(shareUrl);
            return copied ? 'clipboard' : 'failed';
        }
    };

    return { share, copyToClipboard };
};

export default useShare;
