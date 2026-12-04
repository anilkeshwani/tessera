/** One note with a fenced Mermaid block per diagram type that the bundled Mermaid 12.4.1 parses and renders. */
export const MERMAID_DIAGRAMS: { type: string; source: string }[] = [
  { type: 'flowchart', source: `flowchart LR
  A[Collect notes] --> B{Has tags?}
  B -->|yes| C[File by tag]
  B -->|no| D[Inbox]
  C --> E((Review))
  D --> E
  subgraph Weekly
    E --> F[Archive]
  end` },
  { type: 'sequenceDiagram', source: `sequenceDiagram
  autonumber
  participant U as Writer
  participant E as Editor
  participant S as Store
  U->>E: Type a paragraph
  activate E
  E->>S: Save draft
  S-->>E: Saved
  deactivate E
  Note over E,S: Debounced by 300 ms
  loop Every minute
    E->>S: Snapshot
  end
  alt Conflict
    S-->>U: Ask to merge
  else Clean
    S-->>U: Done
  end` },
  { type: 'classDiagram', source: `classDiagram
  class Note {
    +String path
    +String body
    +save() bool
  }
  class Folder {
    +String name
    +list() Note[]
  }
  class Tag
  Folder "1" o-- "*" Note
  Note --> Tag : labels
  Note <|-- Daily` },
  { type: 'stateDiagram-v2', source: `stateDiagram-v2
  [*] --> Draft
  Draft --> Review : submit
  Review --> Draft : changes
  Review --> Published : approve
  state Published {
    [*] --> Live
    Live --> Archived
  }
  Published --> [*]` },
  { type: 'erDiagram', source: `erDiagram
  NOTE ||--o{ LINK : contains
  NOTE }o--o{ TAG : has
  NOTE {
    string path PK
    string title
    int words
  }
  TAG {
    string name PK
  }
  LINK {
    string target
  }` },
  { type: 'journey', source: `journey
  title Morning writing
  section Wake
    Coffee: 5: Writer
    Read inbox: 3: Writer, Cat
  section Write
    Draft essay: 4: Writer
    Edit: 2: Writer, Editor` },
  { type: 'gantt', source: `gantt
  title Release plan
  dateFormat YYYY-MM-DD
  excludes weekends
  section Design
    Sketches      :done, d1, 2026-01-05, 4d
    Review        :active, d2, after d1, 3d
  section Build
    Editor        :b1, after d2, 6d
    Sync          :crit, b2, after b1, 4d
    Milestone     :milestone, m1, after b2, 0d` },
  { type: 'pie', source: `pie showData
  title Notes by folder
  "Projects" : 42
  "Areas" : 31
  "Resources" : 25
  "Archive" : 19
  "Daily" : 15
  "Inbox" : 11
  "Templates" : 7
  "Attachments" : 5
  "Clippings" : 4
  "Meetings" : 3` },
  { type: 'quadrantChart', source: `quadrantChart
  title Feature triage
  x-axis Low effort --> High effort
  y-axis Low value --> High value
  quadrant-1 Plan
  quadrant-2 Do now
  quadrant-3 Skip
  quadrant-4 Maybe
  Search: [0.3, 0.8]
  Sync: [0.8, 0.9]
  Themes: [0.4, 0.3]
  Graph: [0.7, 0.4]` },
  { type: 'requirementDiagram', source: `requirementDiagram
  requirement fast_open {
    id: 1
    text: Open a note in under 50 ms
    risk: medium
    verifymethod: test
  }
  element editor {
    type: module
  }
  editor - satisfies -> fast_open` },
  { type: 'gitGraph', source: `gitGraph
  commit
  branch feature
  checkout feature
  commit
  commit
  branch fix
  checkout fix
  commit
  checkout main
  merge feature
  branch docs
  checkout docs
  commit
  checkout main
  merge docs
  commit tag: "v1.0"
  branch hotfix
  checkout hotfix
  commit
  branch spike
  checkout spike
  commit
  branch extra
  checkout extra
  commit
  branch more
  checkout more
  commit` },
  { type: 'C4Context', source: `C4Context
  title Notes system
  Person(writer, "Writer", "Writes notes")
  System(app, "Notes app", "Stores Markdown")
  System_Ext(sync, "Sync service", "Copies files")
  Rel(writer, app, "Uses")
  Rel(app, sync, "Pushes to")` },
  { type: 'mindmap', source: `mindmap
  root((Knowledge))
    Capture
      Clippings
    Organize
      Folders
    Distill
      Highlights
    Express
      Essays
    Review
      Weekly
    Connect
      Backlinks
    Search
      Queries
    Plan
      Goals
    Archive
      Old projects
    Share
      Exports
    Learn
      Courses` },
  { type: 'timeline', source: `timeline
  title Notebook history
  2019 : Paper notebooks
  2020 : Plain text files
  2021 : Linked notes
  2022 : Daily notes : Templates
  2023 : Graph view
  2024 : Canvas
  2025 : Sync` },
  { type: 'sankey-beta', source: `sankey-beta
Inbox,Projects,30
Inbox,Archive,12
Projects,Essays,18
Projects,Archive,12
Essays,Published,10` },
  { type: 'xychart-beta', source: `xychart-beta
  title "Notes per month"
  x-axis [jan, feb, mar, apr, may, jun]
  y-axis "Notes" 0 --> 120
  bar [40, 55, 70, 65, 90, 110]
  line [30, 45, 60, 70, 80, 100]` },
  { type: 'block-beta', source: `block-beta
  columns 3
  a["Capture"] b["Process"] c["Publish"]
  d["Inbox"]:2 e["Archive"]` },
  { type: 'packet-beta', source: `packet-beta
  0-15: "Source port"
  16-31: "Destination port"
  32-63: "Sequence number"
  64-95: "Acknowledgment"` },
  { type: 'kanban', source: `kanban
  todo[To do]
    t1[Write outline]
    t2[Collect sources]
  doing[In progress]
    t3[Draft intro]
  done[Done]
    t4[Pick topic]` },
  { type: 'architecture-beta', source: `architecture-beta
  group app(cloud)[App]
  service db(database)[Notes DB] in app
  service api(server)[API] in app
  service disk(disk)[Files] in app
  db:L -- R:api
  disk:T -- B:db` },
  { type: 'radar-beta', source: `radar-beta
  title Skills
  axis a["Writing"], b["Research"], c["Editing"], d["Design"], e["Coding"]
  curve x["Alice"]{4, 3, 5, 2, 3}
  curve y["Bob"]{2, 5, 3, 4, 4}
  max 5` },
  { type: 'treemap-beta', source: `treemap-beta
"Vault"
    "Projects"
        "Essay": 30
        "Talk": 20
    "Areas"
        "Health": 15
        "Home": 10` },
  { type: 'venn-beta', source: `venn-beta
  set A["Notes"]
  set B["Tasks"]
  union A,B["Linked"]` },
  { type: 'ishikawa-beta', source: `ishikawa-beta
  Slow startup
    Disk
      Large index
    Code
      Eager imports
    Network
      Sync on boot` },
  { type: 'treeView-beta', source: `treeView-beta
  vault/
    notes/
      today.md
      ideas.md
    assets/
      cover.png` },
  { type: 'wardley-beta', source: `wardley-beta
  title Note taking
  anchor Writer [0.95, 0.6]
  component Editor [0.8, 0.5]
  component Storage [0.4, 0.8]
  Writer -> Editor
  Editor -> Storage` },
  { type: 'railroad-ebnf-beta', source: `railroad-ebnf-beta
  digit = "0" | "1" | "2" ;
  number = digit, { digit } ;` },
  { type: 'cynefin-beta', source: `cynefin-beta
  title Note app triage
  complex
    "Tag suggestions"
    "Sync conflicts"
  complicated
    "Search ranking"
  clear
    "Create folder"
  chaotic
    "Lost drafts"
  confusion
    "Unclear sharing rules"
  complex --> complicated : "analyze"
  chaotic --> complex : "stabilize"` },
  { type: 'railroad-beta', source: `railroad-beta
  title Note path
  note = sequence(terminal("note"), optional(nonterminal("tag")), zeroOrMore(nonterminal("folder")));
  tag = choice(terminal("work"), terminal("home"), special("any label"));
  folder = oneOrMore(nonterminal("name"));` },
  { type: 'railroad-abnf-beta', source: `railroad-abnf-beta
  note = "note" 1*tag [folder] ;
  tag = "#" 1*ALPHA / "draft" ;
  folder = %x2F name ;
  name = 1*(ALPHA / DIGIT) ;` },
  { type: 'railroad-peg-beta', source: `railroad-peg-beta
  Note <- "note" Tag+ Folder? ;
  Tag <- "#" Word / "draft" ;
  Folder <- "/" Word ("/" Word)* ;
  Word <- !"/" . ;` },
  { type: 'eventmodeling', source: `eventmodeling
  tf 01 ui NoteEditor
  tf 02 cmd SaveNote ->> 01
  tf 03 evt NoteSaved ->> 02
  tf 04 rmo NoteList ->> 03
  tf 05 pcr TagIndexer ->> 03
  tf 06 evt TagsAssigned ->> 05` },
  { type: 'usecase-beta', source: `usecase-beta
  actor Writer
  actor Reviewer
  actor Admin
  systemBoundary Notes["Note app"]
    usecase1(Write note)
    usecase2(Tag note)
    usecase3(Organize folders)
    usecase4(Review draft)
  end
  Writer --> usecase1
  Writer --> usecase2
  Writer --> usecase3
  Reviewer --> usecase4
  Admin --> usecase3
  usecase2 ..>: include usecase1` },
  { type: 'swimlane-beta', source: `swimlane-beta
  subgraph Writer
    A[Draft note] --> B[Add tags]
  end
  subgraph Editor
    C[Review draft] --> D{Approved?}
  end
  subgraph Archive
    E[Move to folder]
  end
  B --> C
  D -->|yes| E
  D -->|no| A` },
  { type: 'agentflow', source: `agentflow
  start --> plan
  plan --> act
  act --> stop` },
  { type: 'info', source: `info` },
];

/** The note text: a heading, then every diagram under its own subheading. */
export function mermaidNote(): string {
  const parts = MERMAID_DIAGRAMS.map((d) => '## ' + d.type + '\n\n```mermaid\n' + d.source + '\n```\n');
  return '# Diagram gallery\n\n' + parts.join('\n');
}
