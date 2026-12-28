from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "DocuSift"
    data_dir: Path = Path("/data/storage")
    inbox_dir: Path = Path("/data/inbox")
    static_dir: Path = Path("/app/static")

    # Meilisearch
    meili_url: str = "http://meilisearch:7700"
    meili_master_key: str = "docusift-master-key-change-me"
    meili_index_name: str = "docusift_pages"
    meili_task_timeout_ms: int = 180_000
    meili_task_poll_interval_ms: int = 250

    # OCR & ingestion
    ocr_languages: str = "deu+eng"
    ocr_min_chars_per_page: int = 25
    ocr_workers: int = 2
    ocr_jobs_per_doc: int = 2

    # Folder watcher: "consume" moves PDFs out of inbox into storage; "watch" leaves them in place
    inbox_mode: str = "consume"
    inbox_poll_interval_sec: float = 3.0
    inbox_settle_sec: float = 1.5

    @property
    def pdfs_dir(self) -> Path:
        return self.data_dir / "pdfs"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "docusift.db"


settings = Settings()
