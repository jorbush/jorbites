'use client';

import WriteToDeleteModal from '@/app/components/modals/WriteToDeleteModal';
import { useTranslation } from 'react-i18next';
import { Dispatch, SetStateAction, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import axios from 'axios';

interface DeleteRecipeModalProps {
    id: string;
    open: boolean;
    setIsOpen: Dispatch<SetStateAction<boolean>>;
    requiresTwoFactor?: boolean;
}

const DeleteRecipeModal: React.FC<DeleteRecipeModalProps> = ({
    open,
    setIsOpen,
    id,
    requiresTwoFactor = false,
}) => {
    const { t } = useTranslation();
    const { push, refresh } = useRouter() || {};
    const [twoFactorCode, setTwoFactorCode] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const twoFactorInputId = useId();

    const handleSetIsOpen: Dispatch<SetStateAction<boolean>> = (value) => {
        const nextOpen = typeof value === 'function' ? value(open) : value;
        if (!nextOpen) {
            setTwoFactorCode('');
        }
        setIsOpen(value);
    };

    const handleDeleteRecipe = async () => {
        if (isLoading) return;

        if (requiresTwoFactor && !twoFactorCode.trim()) {
            toast.error(
                t('enter_2fa_code_error') ||
                    'Please enter your verification code'
            );
            return;
        }

        setIsLoading(true);
        try {
            if (requiresTwoFactor) {
                await axios.delete(`/api/recipe/${id}`, {
                    data: { twoFactorCode: twoFactorCode.trim() },
                });
            } else {
                await axios.delete(`/api/recipe/${id}`);
            }
            toast.success(t('recipe_deleted'));
            setTwoFactorCode('');
            setIsOpen(false);
            push?.('/');
            refresh?.();
        } catch (error: any) {
            const errorMessage =
                error?.response?.data?.error || t('something_went_wrong');
            toast.error(errorMessage);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <WriteToDeleteModal
            open={open}
            setIsOpen={handleSetIsOpen}
            onConfirm={handleDeleteRecipe}
            title={t('delete_recipe') || 'Delete Recipe'}
            canConfirm={!requiresTwoFactor || Boolean(twoFactorCode.trim())}
            onValidationFailed={() =>
                toast.error(
                    t('enter_2fa_code_error') ||
                        'Please enter your verification code'
                )
            }
            extraContent={
                requiresTwoFactor ? (
                    <div className="flex flex-col gap-1.5">
                        <label
                            htmlFor={twoFactorInputId}
                            className="text-xs font-medium text-neutral-700 dark:text-neutral-300"
                        >
                            {t('delete_account_2fa_prompt') ||
                                'Enter your 6-digit 2FA code or a backup recovery code'}
                        </label>
                        <input
                            id={twoFactorInputId}
                            type="text"
                            inputMode="text"
                            autoComplete="one-time-code"
                            value={twoFactorCode}
                            onChange={(e) => setTwoFactorCode(e.target.value)}
                            disabled={isLoading}
                            placeholder="000000 / XXXX-XXXX"
                            data-testid="delete-recipe-2fa-input"
                            className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-sm tracking-widest text-neutral-900 focus:border-neutral-900 focus:outline-hidden disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white dark:focus:border-neutral-300"
                        />
                    </div>
                ) : undefined
            }
        />
    );
};

export default DeleteRecipeModal;
