import { NextResponse, after } from 'next/server';
import getCurrentUser from '@/app/actions/getCurrentUser';
import { emitServerAnalyticsEvent } from '@/app/lib/analytics/server';
import { logger } from '@/app/lib/axiom/server';
import { DraftService } from '@/app/services/draftService';

export async function GET(request: Request) {
    try {
        const url = new URL(request.url);
        const draftId = url.searchParams.get('draft');
        const token = url.searchParams.get('token');

        if (!draftId || !token) {
            return NextResponse.redirect(
                new URL('/?error=invalid_invite_link', request.url)
            );
        }

        const currentUser = await getCurrentUser();
        if (!currentUser) {
            const redirectUrl = `/api/draft/join?draft=${draftId}&token=${token}`;
            return NextResponse.redirect(
                new URL(
                    `/login?callbackUrl=${encodeURIComponent(redirectUrl)}`,
                    request.url
                )
            );
        }

        const result = await DraftService.joinSharedDraft(
            draftId,
            token,
            currentUser
        );

        if (!result.success) {
            logger.warn('GET /api/draft/join - failed', {
                draftId,
                error: result.error,
            });
            return NextResponse.redirect(
                new URL(`/?error=${result.error}`, request.url)
            );
        }

        logger.info('GET /api/draft/join - success', {
            draftId,
            userId: currentUser.id,
        });

        after(async () => {
            await emitServerAnalyticsEvent({
                category: 'funnel',
                name: 'collab_draft_step',
                path: '/api/draft/join',
                locale: currentUser.language || undefined,
                props: {
                    step: 'joined',
                },
            });
        });

        return NextResponse.redirect(
            new URL(`/?draft=${draftId}&joined=true`, request.url)
        );
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error('GET /api/draft/join - error', { error: message });
        return NextResponse.redirect(
            new URL('/?error=failed_to_join_draft', request.url)
        );
    }
}
