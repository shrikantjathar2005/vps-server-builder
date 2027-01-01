from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field
from enum import Enum
import datetime

class PhaseStatus(str, Enum):
    IDLE = "idle"
    RUNNING = "running"
    SUCCESS = "success"
    FAILED = "failed"
    SKIPPED = "skipped"

class PhaseInfo(BaseModel):
    phase_id: int
    name: str
    title: str
    description: str
    status: PhaseStatus = PhaseStatus.IDLE
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    exit_code: Optional[int] = None
    log_output: str = ""

class PhaseExecutionRequest(BaseModel):
    profile_id: Optional[str] = None
    profile: Optional[Dict[str, Any]] = None
    phase_id: Optional[int] = None # None means run all phases
    stop_on_error: bool = True
    dry_run: bool = False

class PhaseExecutionLog(BaseModel):
    timestamp: str = Field(default_factory=lambda: datetime.datetime.now(datetime.timezone.utc).isoformat())
    phase_id: int
    stream: str # 'stdout', 'stderr', 'system'
    message: str

class CommandResult(BaseModel):
    command: str
    exit_code: int
    stdout: str
    stderr: str
    duration_sec: float
