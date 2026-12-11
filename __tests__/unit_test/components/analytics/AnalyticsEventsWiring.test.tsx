import React from 'react';
import {
    render,
    screen,
    fireEvent,
    waitFor,
    renderHook,
    act,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/app/lib/analytics/client', () => ({
    trackAnalyticsEvent: vi.fn(),
}));

vi.mock('axios', () => ({
    default: {
        get: vi.fn().mockResolvedValue({ data: null }),
        post: vi.fn().mockResolvedValue({ data: { draftId: 'draft-1' } }),
    },
}));

vi.mock('next/link', () => ({
    default: ({ children, href, onClick, ...props }: any) => (
        <a
            href={href}
            onClick={(e) => {
                e.preventDefault();
                onClick?.(e);
            }}
            {...props}
        >
            {children}
        </a>
    ),
}));

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));

vi.mock('react-hot-toast', () => {
    const toastFn = Object.assign(vi.fn(), {
        success: vi.fn(),
        error: vi.fn(),
        loading: vi.fn(() => 'toast-id'),
    });
    return {
        default: toastFn,
        toast: toastFn,
    };
});

vi.mock('@/app/i18n', () => ({
    default: {
        language: 'en',
        changeLanguage: vi.fn(),
    },
}));

vi.mock('@/app/utils/cookingAudioEngine', () => ({
    CookingAudioEngine: vi.fn().mockImplementation(function () {
        return {
            startMusic: vi.fn(),
            stopMusic: vi.fn(),
            playTimerAlarm: vi.fn(),
            playStepAdvance: vi.fn(),
            playStepComplete: vi.fn(),
            playCelebrationFanfare: vi.fn(),
            dispose: vi.fn(),
        };
    }),
    unlockCookingAudio: vi.fn(),
}));

vi.mock('@/app/actions/push-notifications', () => ({
    subscribeUser: vi.fn().mockResolvedValue({ success: true }),
    unsubscribeUser: vi.fn().mockResolvedValue({ success: true }),
}));

import { trackAnalyticsEvent } from '@/app/lib/analytics/client';
import WeeklyChallenge from '@/app/components/events/WeeklyChallenge';
import LanguageSelector from '@/app/components/settings/LanguageSelector';
import WeeklyShoppingListModal from '@/app/components/modals/WeeklyShoppingListModal';
import ExportCalendarModal from '@/app/components/modals/ExportCalendarModal';
import DraftOwnerInviteSection from '@/app/components/modals/draft-invite/DraftOwnerInviteSection';
import DraftViewerInviteSection from '@/app/components/modals/draft-invite/DraftViewerInviteSection';
import CourseLayout from '@/app/components/courses/core/CourseLayout';
import RecipeHead from '@/app/components/recipes/RecipeHead';
import { useCookingGuideController } from '@/app/components/recipes/CookingGuide/useCookingGuideController';
import { FiBookOpen } from 'react-icons/fi';

describe('Client analytics event wiring (#1884)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(global.navigator, 'clipboard', {
            value: {
                writeText: vi.fn().mockResolvedValue(undefined),
            },
            writable: true,
            configurable: true,
        });
        Object.defineProperty(global.navigator, 'share', {
            value: undefined,
            writable: true,
            configurable: true,
        });
    });

    it('emits weekly_challenge_click when clicking WeeklyChallenge CTA', () => {
        render(
            <WeeklyChallenge
                challenge={{
                    id: 'ch-1',
                    type: 'category',
                    value: 'Dessert',
                    startDate: new Date().toISOString(),
                    endDate: new Date(Date.now() + 86400000).toISOString(),
                    isActive: true,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                }}
            />
        );

        const link = screen.getByRole('link');
        fireEvent.click(link);

        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'discovery',
            'weekly_challenge_click',
            { challenge_type: 'category' }
        );
    });

    it('emits language_change when selecting a language in LanguageSelector', () => {
        render(<LanguageSelector />);
        const trigger = screen.getByRole('button');
        fireEvent.click(trigger);
        const catalanOption = screen.getByText('Català');
        fireEvent.click(catalanOption);

        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'feature',
            'language_change',
            { language: 'ca' }
        );
    });

    it('emits weekly_shopping_list_open once when WeeklyShoppingListModal opens', () => {
        const meals: any[] = [
            {
                id: 'm1',
                day: 'monday',
                mealType: 'lunch',
                recipe: {
                    id: 'r1',
                    title: 'Salad',
                    ingredients: ['Lettuce', 'Tomato'],
                },
            },
        ];

        const { rerender } = render(
            <WeeklyShoppingListModal
                isOpen={false}
                onClose={vi.fn()}
                meals={meals}
                planningName="Secret Plan Name"
            />
        );
        expect(trackAnalyticsEvent).not.toHaveBeenCalled();

        rerender(
            <WeeklyShoppingListModal
                isOpen={true}
                onClose={vi.fn()}
                meals={meals}
                planningName="Secret Plan Name"
            />
        );
        expect(trackAnalyticsEvent).toHaveBeenCalledTimes(1);
        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'feature',
            'weekly_shopping_list_open',
            { recipe_count: 1, ingredient_count: 2 }
        );
    });

    it('emits calendar_export on ICS download in ExportCalendarModal without planning name PII', () => {
        const originalCreateObjectURL = URL.createObjectURL;
        const originalRevokeObjectURL = URL.revokeObjectURL;
        URL.createObjectURL = vi.fn(() => 'blob:test');
        URL.revokeObjectURL = vi.fn();

        const onClose = vi.fn();
        render(
            <ExportCalendarModal
                isOpen={true}
                onClose={onClose}
                planningName="Private Family Meals"
                meals={[{ id: 'm1', day: 'monday', mealType: 'dinner' } as any]}
            />
        );

        const downloadBtn = screen.getByText('download_ics');
        fireEvent.click(downloadBtn);

        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'feature',
            'calendar_export',
            { meal_count: 1 }
        );

        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
    });

    it('emits collab_draft_step (link_copied) from owner and viewer invite sections', async () => {
        const { unmount } = render(
            <DraftOwnerInviteSection
                inviteUrl="https://jorbites.com/api/draft/join?draft=1&token=abc"
                isRegenerating={false}
                onRegenerate={vi.fn()}
            />
        );
        fireEvent.click(screen.getByTestId('copy-invite-link-btn'));

        await waitFor(() => {
            expect(trackAnalyticsEvent).toHaveBeenCalledWith(
                'funnel',
                'collab_draft_step',
                { step: 'link_copied', source: 'invite_modal_owner' }
            );
        });

        unmount();
        vi.clearAllMocks();

        render(
            <DraftViewerInviteSection inviteUrl="https://jorbites.com/api/draft/join?draft=1&token=abc" />
        );
        fireEvent.click(screen.getByTestId('copy-invite-link-btn'));

        await waitFor(() => {
            expect(trackAnalyticsEvent).toHaveBeenCalledWith(
                'funnel',
                'collab_draft_step',
                { step: 'link_copied', source: 'invite_modal_viewer' }
            );
        });
    });

    it('emits course_step (started) on CourseLayout mount only when course is not yet completed', () => {
        window.history.pushState({}, '', '/courses/jorbites-basics');

        const { unmount } = render(
            <CourseLayout
                courseTitle="Jorbites Basics"
                courseDescription="Intro course"
                headerIcon={FiBookOpen}
                steps={[
                    {
                        id: 'intro',
                        title: 'Intro',
                        icon: FiBookOpen,
                        isCompleted: false,
                    },
                    {
                        id: 'test',
                        title: 'Test',
                        icon: FiBookOpen,
                        isCompleted: false,
                    },
                ]}
                activeStep="intro"
                onSelectStep={vi.fn()}
            >
                <div>Body</div>
            </CourseLayout>
        );

        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'funnel',
            'course_step',
            { step: 'started', course_id: 'jorbites-basics' }
        );

        unmount();
        vi.clearAllMocks();

        render(
            <CourseLayout
                courseTitle="Jorbites Basics"
                courseDescription="Intro course"
                headerIcon={FiBookOpen}
                steps={[
                    {
                        id: 'test',
                        title: 'Test',
                        icon: FiBookOpen,
                        isCompleted: true,
                    },
                ]}
                activeStep="test"
                onSelectStep={vi.fn()}
            >
                <div>Body</div>
            </CourseLayout>
        );

        expect(trackAnalyticsEvent).not.toHaveBeenCalled();
    });

    it('emits recipe_share on successful share in RecipeHead', async () => {
        render(
            <RecipeHead
                title="Paella"
                minutes="45"
                imagesSrc={['/img.jpg']}
            />
        );

        fireEvent.click(screen.getByLabelText('Share'));

        await waitFor(() => {
            expect(trackAnalyticsEvent).toHaveBeenCalledWith(
                'feature',
                'recipe_share',
                { method: 'clipboard' }
            );
        });
    });

    it('emits cooking_audio_toggle on music toggle and vibe change', () => {
        const { result } = renderHook(() =>
            useCookingGuideController({
                steps: ['Chop onions', 'Saute'],
                ingredientsCount: 2,
                isStepCompleted: () => false,
                onToggleStep: vi.fn(),
                onClose: vi.fn(),
            })
        );

        act(() => {
            result.current.handleToggleMusic();
        });
        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'feature',
            'cooking_audio_toggle',
            { action: 'pause', vibe: 'lofi' }
        );

        act(() => {
            result.current.handleSelectVibe('zen');
        });
        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'feature',
            'cooking_audio_toggle',
            { action: 'vibe_change', vibe: 'zen' }
        );
    });

    it('emits course_step (cert_shared) when clicking LinkedIn share in CertificateDownloadLinkSection', async () => {
        const { default: CertificateDownloadLinkSection } =
            await import('@/app/components/courses/certificate/CertificateDownloadLinkSection');
        const mockPdfModule: any = {
            Document: ({ children }: any) => <div>{children}</div>,
            Page: ({ children }: any) => <div>{children}</div>,
            Text: ({ children }: any) => <span>{children}</span>,
            View: ({ children }: any) => <div>{children}</div>,
            Image: () => null,
            PDFDownloadLink: ({ children }: any) => (
                <button type="button">{children({ loading: false })}</button>
            ),
        };

        render(
            <CertificateDownloadLinkSection
                pdfModule={mockPdfModule}
                styles={{}}
                name="Chef"
                dateString="2026-01-01"
                certId="cert-123"
                logoUrl="/logo.png"
                labels={{
                    completion: 'COMPLETION',
                    presentedTo: 'To',
                    description: 'Desc',
                    team: 'Team',
                    date: 'Date',
                    certIdLabel: 'ID',
                }}
                courseTitle="Jorbites Basics"
                downloadLabel="Download"
                linkedInUrl="https://www.linkedin.com/profile/add?name=test"
                shareLinkedInLabel="Add to LinkedIn"
            />
        );

        const linkedInLink = screen.getByText('Add to LinkedIn').closest('a')!;
        linkedInLink.addEventListener('click', (e) => e.preventDefault());
        fireEvent.click(linkedInLink);

        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'funnel',
            'course_step',
            { step: 'cert_shared', channel: 'linkedin' }
        );
    });

    it('emits push_permission (denied) in PushNotificationManager when notification permission is denied', async () => {
        const { default: PushNotificationManager } =
            await import('@/app/components/settings/PushNotificationManager');

        Object.defineProperty(window, 'PushManager', {
            value: {},
            writable: true,
            configurable: true,
        });
        Object.defineProperty(global.navigator, 'serviceWorker', {
            value: {
                register: vi.fn().mockResolvedValue({
                    pushManager: {
                        getSubscription: vi.fn().mockResolvedValue(null),
                    },
                }),
                ready: Promise.resolve({
                    pushManager: {
                        subscribe: vi.fn(),
                    },
                }),
            },
            writable: true,
            configurable: true,
        });
        Object.defineProperty(global, 'Notification', {
            value: { permission: 'denied' },
            writable: true,
            configurable: true,
        });

        render(<PushNotificationManager />);
        const toggle = screen.getByRole('switch');
        fireEvent.click(toggle);

        await waitFor(() => {
            expect(trackAnalyticsEvent).toHaveBeenCalledWith(
                'feature',
                'push_permission',
                { status: 'denied' }
            );
        });
    });

    it('emits collab_draft_step (invite_opened) when DraftInviteModal opens', async () => {
        const { default: useDraftInviteModal } =
            await import('@/app/hooks/useDraftInviteModal');
        const { default: DraftInviteModal } =
            await import('@/app/components/modals/DraftInviteModal');

        act(() => {
            useDraftInviteModal.setState({ isOpen: false, draftId: null });
        });

        render(<DraftInviteModal currentUser={null} />);
        expect(trackAnalyticsEvent).not.toHaveBeenCalled();

        act(() => {
            useDraftInviteModal.getState().onOpen('draft-123');
        });

        await waitFor(() => {
            expect(trackAnalyticsEvent).toHaveBeenCalledWith(
                'funnel',
                'collab_draft_step',
                { step: 'invite_opened' }
            );
        });

        act(() => {
            useDraftInviteModal.getState().onClose();
        });
    });

    it('emits recipe_create_step (draft_saved) once per modal session in useDraftPersistence', async () => {
        const { useDraftPersistence } =
            await import('@/app/hooks/useDraftPersistence');

        const recipeModal: any = {
            isOpen: true,
            activeDraftId: null,
            bindDraftId: vi.fn(),
            onOpenSharedDraft: vi.fn(),
        };

        const form: any = {
            watch: vi.fn(),
            getValues: vi.fn(() => ({
                title: 'Tacos',
                categories: ['Dinner'],
                ingredients: ['Tortilla'],
                steps: ['Cook'],
            })),
            setValue: vi.fn(),
        };

        const { result } = renderHook(() =>
            useDraftPersistence({ recipeModal })
        );

        await act(async () => {
            await result.current.saveDraft(form, 0, null, 1, 1, 'list', 'list');
            await result.current.saveDraft(
                form,
                1,
                null,
                1,
                1,
                'list',
                'list',
                1
            );
        });

        expect(trackAnalyticsEvent).toHaveBeenCalledTimes(1);
        expect(trackAnalyticsEvent).toHaveBeenCalledWith(
            'funnel',
            'recipe_create_step',
            { step: 'draft_saved', trigger: 'manual' }
        );
    });
});
