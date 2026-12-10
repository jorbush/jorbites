import React from 'react';
import {
    render,
    screen,
    fireEvent,
    waitFor,
    cleanup,
} from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import DeleteRecipeModal from '@/app/components/modals/DeleteRecipeModal';

vi.mock('axios');
vi.mock('react-hot-toast', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

const mockPush = vi.fn();
const mockRefresh = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({
        push: mockPush,
        refresh: mockRefresh,
    }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

vi.mock('@/app/components/modals/WriteToDeleteModal', () => ({
    default: ({
        open,
        setIsOpen,
        onConfirm,
        extraContent,
        canConfirm = true,
        onValidationFailed,
    }: any) =>
        open ? (
            <div data-testid="write-to-delete-modal">
                {extraContent}
                <button
                    data-testid="confirm-delete-recipe"
                    onClick={() => {
                        if (!canConfirm) {
                            onValidationFailed?.();
                            return;
                        }
                        onConfirm();
                    }}
                >
                    Confirm
                </button>
                <button
                    data-testid="cancel-delete-recipe"
                    onClick={() => setIsOpen(false)}
                >
                    Cancel
                </button>
            </div>
        ) : null,
}));

describe('<DeleteRecipeModal />', () => {
    const mockSetIsOpen = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        cleanup();
    });

    it('deletes recipe without 2FA input when requiresTwoFactor is false', async () => {
        vi.mocked(axios.delete).mockResolvedValueOnce({ data: {} });

        render(
            <DeleteRecipeModal
                id="recipe-1"
                open={true}
                setIsOpen={mockSetIsOpen}
            />
        );

        expect(screen.queryByTestId('delete-recipe-2fa-input')).toBeNull();
        fireEvent.click(screen.getByTestId('confirm-delete-recipe'));

        await waitFor(() => {
            expect(axios.delete).toHaveBeenCalledWith('/api/recipe/recipe-1');
            expect(toast.success).toHaveBeenCalledWith('recipe_deleted');
            expect(mockPush).toHaveBeenCalledWith('/');
            expect(mockRefresh).toHaveBeenCalled();
        });
    });

    it('requires and sends twoFactorCode when requiresTwoFactor is true', async () => {
        vi.mocked(axios.delete).mockResolvedValueOnce({ data: {} });

        render(
            <DeleteRecipeModal
                id="recipe-1"
                open={true}
                setIsOpen={mockSetIsOpen}
                requiresTwoFactor={true}
            />
        );

        const codeInput = screen.getByTestId('delete-recipe-2fa-input');
        expect(codeInput).toBeDefined();

        // Submitting without code fails validation and does not call DELETE
        fireEvent.click(screen.getByTestId('confirm-delete-recipe'));
        expect(axios.delete).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalledWith('enter_2fa_code_error');

        // Entering 2FA code sends it in the DELETE request body
        fireEvent.change(codeInput, { target: { value: '123456' } });
        fireEvent.click(screen.getByTestId('confirm-delete-recipe'));

        await waitFor(() => {
            expect(axios.delete).toHaveBeenCalledWith('/api/recipe/recipe-1', {
                data: { twoFactorCode: '123456' },
            });
            expect(toast.success).toHaveBeenCalledWith('recipe_deleted');
            expect(mockPush).toHaveBeenCalledWith('/');
            expect(mockRefresh).toHaveBeenCalled();
        });
    });

    it('shows API error message and does not redirect when deletion fails', async () => {
        vi.mocked(axios.delete).mockRejectedValueOnce({
            response: {
                data: { error: 'Invalid two-factor authentication code' },
            },
        });

        render(
            <DeleteRecipeModal
                id="recipe-1"
                open={true}
                setIsOpen={mockSetIsOpen}
                requiresTwoFactor={true}
            />
        );

        fireEvent.change(screen.getByTestId('delete-recipe-2fa-input'), {
            target: { value: '000000' },
        });
        fireEvent.click(screen.getByTestId('confirm-delete-recipe'));

        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith(
                'Invalid two-factor authentication code'
            );
            expect(mockPush).not.toHaveBeenCalled();
        });
    });
});
