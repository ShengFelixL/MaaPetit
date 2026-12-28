import { BookOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { StoryAuctionPanel } from './storyAuction/StoryAuctionPanel';
import { openDocsPage } from '@/utils/docsLinks';
import { Button } from '@/components/ui/Button';
import { PageFrame, PageHeader } from '@/components/ui/PageFrame';

export function MiniGamesPage() {
  const { t, i18n } = useTranslation();
  const title = t('redesign.nav.minigames');
  return (
    <PageFrame>
      <PageHeader
        title={title}
        actions={
          <Button
            icon={<BookOpen size={15} />}
            tooltip={t('docs.openTutorialHint')}
            onClick={() => void openDocsPage('manual/features/minigames/', i18n.language)}
          >
            {t('docs.tutorial')}
          </Button>
        }
      />
      <div className="px-[var(--mp-page-gutter)] py-4">
        <section className="mp-card divide-y divide-border" aria-label={title}>
          <StoryAuctionPanel />
        </section>
      </div>
    </PageFrame>
  );
}
