import React, { useState, useEffect, useCallback } from "react";
import { DragDropContext, Droppable, Draggable } from "@hello-pangea/dnd";
import confetti from "canvas-confetti";
import * as XLSX from "xlsx";
import { useSearch } from "../components/SearchContext";

// Statuses and their color tags
const STATUS = [
  { key: "lead", label: "Lead", color: "bg-yellow-400", icon: "🟡" },
  { key: "contacted", label: "Contacted", color: "bg-blue-400", icon: "🔵" },
  { key: "client", label: "Client", color: "bg-green-400", icon: "🟢" },
  { key: "archived", label: "Archived", color: "bg-red-400", icon: "🔴" },
];

// Remove hardcoded USERS. We'll fetch real users from backend.

// Initial pipeline data
const initialPipeline = {
  lead: [],
  contacted: [],
  client: [],
  archived: [],
};

const API_BASE = process.env.REACT_APP_API_BASE || (window.location.hostname === 'localhost' ? 'http://127.0.0.1:5000' : '');

export default function LeadPipeline() {
  const themeColor = localStorage.getItem('themeColor') || '#00ADB5';
  // Helper: convert hex to rgba for CSS var usage
  const hexToRgba = (hex, alpha = 1) => {
    const h = (hex || '#00ADB5').replace('#','');
    const bigint = parseInt(h.length === 3 ? h.split('').map(c=>c+c).join('') : h, 16);
    const r = (bigint >> 16) & 255;
    const g = (bigint >> 8) & 255;
    const b = bigint & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };
  // Back navigation for the top-right back button
  function goBack() {
    // Use native history to avoid requiring Router context
    try {
      window.history.back();
    } catch (e) {
      // fall back to no-op if something goes wrong
      console.warn('Back navigation failed', e);
    }
  }
  // Helper: sync pipeline state from leadsData
  function syncPipelineFromLeads(leads) {
    const newPipeline = {
      lead: [],
      contacted: [],
      client: [],
      archived: [],
    };
    leads.forEach(lead => {
      const status = lead.status || 'lead';
      if (newPipeline[status]) {
        newPipeline[status].push(lead);
      }
    });
    setPipeline(newPipeline);
  }
  // Normalize leads payloads from backend or other sources to always be an array
  function normalizeLeads(data) {
    if (Array.isArray(data)) return data;
    if (!data) return [];
    // support common shapes: { processed: [...] } or { rows: [...] }
    if (Array.isArray(data.processed)) return data.processed;
    if (Array.isArray(data.rows)) return data.rows;
    // fallback: if object looks like a single lead, wrap it
    if (typeof data === 'object') return [data];
    return [];
  }
  const [pipeline, setPipeline] = useState(initialPipeline);
  const [assignModal, setAssignModal] = useState({ open: false, card: null, status: null });
  const [drawer, setDrawer] = useState({ open: false, card: null, status: null });
  const [customStages, setCustomStages] = useState(STATUS);
  const [leadsData, setLeads] = useState([]);
  const [usersToDivide, setUsersToDivide] = useState([]); // Will be set from backend
  const [isFinalAssigned, setIsFinalAssigned] = useState(false);
  const { searchTerm, setSearchTerm, globalResults, isGlobalSearching } = useSearch();
  const userId = localStorage.getItem('userId');
  const role = localStorage.getItem('role');
  const username = localStorage.getItem('username') || '';
  const [hasUploadedFile, setHasUploadedFile] = useState(false);

  // Fetch leads from backend when component mounts
  useEffect(() => {
    const fetchUrl = role === 'admin' 
      ? 'http://127.0.0.1:5000/api/leads?role=admin'
      : `http://127.0.0.1:5000/api/leads?username=${userId}&role=${role}`;

    fetch(fetchUrl)
      .then(res => res.json())
      .then(data => {
        const arr = normalizeLeads(data);
        setLeads(arr);
        syncPipelineFromLeads(arr);
      })
      .catch(err => console.error("Failed to fetch leads:", err));

    // Fetch users for assignment
    fetch("http://127.0.0.1:5000/api/users")
      .then(res => res.json())
      .then(users => {
        const assignUsers = users
          .filter(u => u.role !== 'admin')
          .map(u => ({
            id: u.id,
            label: u.name || u.username || u.email
          }));
        setUsersToDivide(assignUsers);
      })
      .catch(err => console.error("Failed to fetch users:", err));
  }, [userId, role]); // re-fetch when identity changes

  // Drag and drop handler
  function onDragEnd(result) {
    if (!result.destination) return;
    const { source, destination } = result;
    if (source.droppableId === destination.droppableId && source.index === destination.index) return;

    const sourceList = Array.from(pipeline[source.droppableId]);
    const [moved] = sourceList.splice(source.index, 1);
    const destList = Array.from(pipeline[destination.droppableId]);
    destList.splice(destination.index, 0, moved);

    setPipeline({
      ...pipeline,
      [source.droppableId]: sourceList,
      [destination.droppableId]: destList,
    });

    // Confetti when moved to Client
    if (destination.droppableId === "client") {
      confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      const audio = new Audio("https://assets.mixkit.co/sfx/preview/mixkit-bell-notification-933.mp3");
      audio.play();
    }
  }
  function assignOwner(user) {
    const { card, status } = assignModal;
    setPipeline((prev) => ({
      ...prev,
      [status]: prev[status].map((c) =>
        c.id === card.id ? { ...c, owner: user } : c
      ),
    }));
    setAssignModal({ open: false, card: null, status: null });
  }

  // Divide leads equally among users (round-robin)
  async function divideLeads() {
    if (!leadsData.length || !usersToDivide.length) return;

    // Build UI-only items with temporary local ids, but do NOT include those ids in the server payload
    const uiLeads = leadsData.map((lead, idx) => {
      const user = usersToDivide[idx % usersToDivide.length];
      return {
        ...lead,
        _tmpId: lead.id || `tmp_${Date.now()}_${idx}`, // UI-only temporary id
        owner: user.id,
        status: 'lead'
      };
    });

    // Create payload for server: omit any client-only id fields
    const divided = uiLeads.map(l => {
      const { _tmpId, id, ...rest } = l;
      // only include id if it's a valid integer (updates); otherwise omit so DB inserts a new row
      if (Number.isInteger(Number(id))) return { id: Number(id), ...rest };
      return { ...rest };
    });

    // optimistic update
    const optimistic = normalizeLeads(uiLeads); // keep temp ids for UI
    setLeads(optimistic);
    syncPipelineFromLeads(optimistic);

    try {
      const url = `${API_BASE || ''}/api/leads/bulk-update`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ leads: divided }),
      });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : []; } catch (e) { body = text; }

      if (!res.ok) {
        console.error('bulk-update response error', res.status, body);
        await fetchLeads();
        throw new Error(`bulk-update failed ${res.status}: ${JSON.stringify(body)}`);
      }

      // reconcile: server returned authoritative rows (with real ids) — replace UI temp rows
      // merge server rows into UI: fetch authoritative list
      await fetchLeads();
      return body;
    } catch (err) {
      console.error('bulk-update error:', err);
      await fetchLeads();
      return null;
    }
  }

  // Manually assign a lead to a user
  function assignUploadedLead(idx, user) {
    setLeads(leadsData => {
      const updated = leadsData.map((lead, i) =>
        i === idx ? { ...lead, owner: user } : lead
      );
      syncPipelineFromLeads(updated);
      return updated;
    });
  }

  // Final assign handler (simulate saving to backend or confirming assignment)
  function handleFinalAssign() {
    // Here you could send leadsData to your backend or mark as assigned
    setIsFinalAssigned(true);
    // Optionally show a message or confetti
    confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } });
  }

  // Pipeline analytics
  const totalLeads = Object.values(pipeline).reduce((acc, arr) => acc + arr.length, 0);
  const clientCount = pipeline.client.length;
  const conversionRate = totalLeads ? Math.round((clientCount / totalLeads) * 100) : 0;

  // Custom stage management (add stage)
  function addStage() {
    const newKey = `custom${customStages.length}`;
    setCustomStages([
      ...customStages,
      { key: newKey, label: "New Stage", color: "bg-purple-400", icon: "🟣" },
    ]);
    setPipeline({ ...pipeline, [newKey]: [] });
  }

  // Lead details drawer
  function openDrawer(card, status) {
    setDrawer({ open: true, card, status });
  }

  function closeDrawer() {
    setDrawer({ open: false, card: null, status: null });
  }

  // File upload handler for Excel
  function handleFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      const data = new Uint8Array(evt.target.result);
      const workbook = XLSX.read(data, { type: "array" });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      let leads = XLSX.utils.sheet_to_json(sheet);
      // Ensure every imported lead has a unique id
      leads = leads.map((lead, idx) => ({
        ...lead,
        id: lead.id || `${Date.now()}_${idx}`,
      }));
      const arr = normalizeLeads(leads);
  setLeads(arr);
  setHasUploadedFile(true);
      // Also update pipeline state so leads appear in correct columns
      const newPipeline = {
        lead: [],
        contacted: [],
        client: [],
        archived: [],
      };
      arr.forEach(lead => {
        const status = lead.status || 'lead';
        if (newPipeline[status]) {
          newPipeline[status].push(lead);
        }
      });
      setPipeline(newPipeline);
    };
    reader.readAsArrayBuffer(file);
  }

  async function updateLeadStatus(idx, newStatus) {
    const lead = leadsData[idx];
    if (!lead || !lead.id) return;

    try {
      // Optimistic UI update
      setLeads(prevLeads => {
        const updated = prevLeads.map((l, i) =>
          i === idx ? { ...l, status: newStatus } : l
        );
        syncPipelineFromLeads(updated);
        return updated;
      });

      // Send to server
      const url = `${API_BASE}/api/leads/${lead.id}/status`;
      const res = await fetch(url, {
        method: "PUT",
        headers: { 
          "Content-Type": "application/json", 
          "Accept": "application/json" 
        },
        body: JSON.stringify({ status: newStatus }),
      });

      if (!res.ok) {
        const text = await res.text();
        console.error('Status update failed:', res.status, text);
        // Refresh from server on error to ensure UI matches DB
        await fetchLeads();
        return;
      }

      // Success - refresh from server to ensure consistency
      await fetchLeads();

    } catch (err) {
      console.error('Status update error:', err);
      // Refresh on error to reconcile UI state
      await fetchLeads();
    }
  }

  // helper: get label for owner id
  function getOwnerLabel(owner) {
    if (owner === null || owner === undefined || owner === '') return "Unassigned";
    const u = usersToDivide.find(x => String(x.id) === String(owner));
    return u ? u.label : String(owner);
  }

  // derive local numeric owner id for filtering
  const localOwnerId = (() => {
    if (userId) return Number(userId);
    const u = usersToDivide.find(x => (x.username && x.username === username) || x.label === username || String(x.id) === String(username));
    return u ? u.id : null;
  })();

  // Filter leads based on search term
  const filteredLeads = (role === "admin"
    ? leadsData
    : leadsData.filter(lead => {
        // owner stored as numeric id on server; match by numeric id when available
        if (localOwnerId !== null) return Number(lead.owner) === Number(localOwnerId);
        // fallback: string-match
        const owner = (lead?.owner ?? "").toString().toLowerCase();
        const local = (username ?? "").toString().toLowerCase();
        if (!local) return true;
        return owner.includes(local) || local.includes(owner);
      })
  ).filter(lead =>
     (lead.name || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
     (lead.company || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
     (lead.status || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
     (lead.owner || "").toString().toLowerCase().includes(searchTerm.toLowerCase())
   );

  // Fetch leads helper (for backend sync, if needed)
  const fetchLeads = useCallback(async () => {
    try {
      const username = localStorage.getItem('username') || '';
      const role = localStorage.getItem('role') || '';
      const userId = localStorage.getItem('userId') || '';

      const fetchUrl = role === 'admin'
        ? `${API_BASE}/api/leads?role=admin`
        : `${API_BASE}/api/leads?username=${encodeURIComponent(userId || username)}&role=${encodeURIComponent(role)}`;

      const res = await fetch(fetchUrl, { headers: { 'Accept': 'application/json' } });
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : []; } catch (e) { data = text; }
      if (!res.ok) {
        console.error('fetchLeads failed', res.status, data);
        throw new Error(`leads fetch failed ${res.status}: ${JSON.stringify(data)}`);
      }
      const arr = normalizeLeads(data);
      setLeads(arr);
      syncPipelineFromLeads(arr);
      return arr;
    } catch (err) {
      console.error('fetchLeads error:', err);
      setLeads([]);
      syncPipelineFromLeads([]);
      return [];
    }
  }, []);

  // Global search is provided by SearchContext/GlobalSearch component.

  return (
  <div
    className="min-h-screen bg-gradient-to-br from-[#1A1A2E] via-[#16213E] to-[#0F3460] p-8 text-white font-sans"
    style={{ ['--themeColor']: themeColor, ['--themeColorRgba']: hexToRgba(themeColor, 0.25) }}
  >
      <div className="flex items-center justify-between mb-6">
            <h2 className="text-3xl font-extrabold text-[#00ADB5] flex items-center tracking-tight drop-shadow-lg">
              Lead Status Pipeline
            </h2>
      <div className="flex gap-4 items-center">
              {role === "admin" && (
                <>
                  <label className="flex flex-col items-center justify-center cursor-pointer w-40 h-12">
                    <input
                      type="file"
                      accept=".xlsx, .xls"
                      onChange={handleFileUpload}
                      className="hidden"
                      id="upload-leads"
                    />
                    <span
                      onClick={() => document.getElementById("upload-leads").click()}
                      className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded shadow font-bold transition-transform hover:scale-105 w-full h-12 flex items-center justify-center text-center"
                      style={{ minWidth: "160px" }}
                    >
                      📤 Upload
                    </span>
                  </label>
                  <button
                    onClick={divideLeads}
                    className="bg-green-500 hover:bg-green-600 text-white px-4 py-2 rounded shadow font-bold transition-transform hover:scale-105 w-40 h-12 flex items-center justify-center"
                    disabled={!leadsData.length}
                    style={{ minWidth: "160px" }}
                  >
                    🔀 Divide Leads
                  </button>
                </>
              )}

              {/* Back button on the right - visible to all users */}
              <button
                onClick={goBack}
                aria-label="Go back"
                className="ml-2 bg-[#00ADB5] hover:bg-[#009b9a] text-white px-4 py-2 rounded shadow font-bold flex items-center gap-2"
              >
                <span className="text-lg">←</span>
                <span className="hidden sm:inline">Back</span>
              </button>
            </div>
          </div>

      <div className="mb-4 flex justify-end">
        <input
          type="text"
          placeholder="Search leads..."
          value={searchTerm}
          onChange={e => setSearchTerm(e.target.value)}
          className="px-4 py-2 rounded bg-[#16213E] text-white border border-[#00ADB5] w-64 placeholder-[#B8C1EC] focus:outline-none shadow"
        />
            {/* Global search dropdown */}
            {/** show when user typed 2+ chars or when searching */}
            <div className="relative">
              {(isGlobalSearching || (searchTerm && searchTerm.length >= 2 && globalResults.length > 0)) && (
                <div className="absolute right-0 mt-12 w-[480px] max-h-80 overflow-auto bg-[#0f1724] border border-[#00ADB5] rounded shadow-lg z-50 p-3 text-sm">
                  {isGlobalSearching ? (
                    <div className="text-gray-300">Searching...</div>
                  ) : null}
                  {/* Do not show 'No results' to avoid intrusive UX; empty dropdown will simply show nothing. */}
                  {!isGlobalSearching && globalResults.length > 0 && (
                    <div className="space-y-3">
                      {Object.entries(globalResults.reduce((acc, it) => {
                        const t = it.type || 'other';
                        acc[t] = acc[t] || [];
                        acc[t].push(it);
                        return acc;
                      }, {})).map(([type, items]) => (
                        <div key={type}>
                          <div className="text-xs text-[#00ADB5] font-semibold mb-1">{type.toUpperCase()}</div>
                          <ul className="space-y-1">
                            {items.map((r, i) => (
                              <li key={i} className="px-2 py-1 rounded hover:bg-[#16213E]">
                                <div className="font-medium text-white">{r.name || r.title || r.company || r.originalname || r.email || r.summary || 'Item'}</div>
                                <div className="text-xs text-gray-300">{r.type} {r.email ? `· ${r.email}` : ''}</div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
      </div>

      {/* Show uploaded leads and their owners */}
      {leadsData.length > 0 && (
        <div className="mb-8">
          <h3 className="text-lg font-bold mb-2" style={{ color: themeColor }}>Uploaded Leads</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(role === "admin"
              ? filteredLeads
              : filteredLeads.filter(lead => lead.status === "lead")
            ).map((lead, idx) => (
              <div key={lead.id || `uploaded-${idx}`} className="glass-card flex flex-col">
                <span className="font-bold" style={{ color: themeColor }}>{lead.name || lead.company || `Lead ${idx + 1}`}</span>
                <span className="text-gray-300">Status: {lead.status}</span>
                <span className="text-gray-300">Owner: {getOwnerLabel(lead.owner)}</span>
                {role === "admin" && (
                  <div className="mt-2">
                    <span className="text-xs mr-2" style={{ color: themeColor }}>Assign to:</span>
                    {usersToDivide.map(user => (
                      <button
                        key={user.id}
                        className="text-xs text-white px-2 py-1 rounded mr-2"
                        style={{ background: `linear-gradient(90deg, ${themeColor} 0%, #FF5722 100%)` }}
                        onClick={() => assignUploadedLead(idx, user.id)}
                        disabled={isFinalAssigned}
                      >
                        {user.label}
                      </button>
                    ))}
                  </div>
                )}
                {role === "admin" || Number(lead.owner) === Number(localOwnerId) ? (
                   <div className="mt-2 flex gap-2 items-center">
                     <span className="text-xs mr-2" style={{ color: themeColor }}>Status:</span>
                     <select
                     
                      value={lead.status ?? ''}
                       onChange={e => updateLeadStatus(idx, e.target.value)}
                       className="bg-[#232946] text-white rounded px-2 py-1 text-xs"
                       style={{ border: `1px solid ${themeColor}` }}
                       disabled={isFinalAssigned}
                     >
                       <option value="lead">Lead</option>
                       <option value="contacted">Contacted</option>
                       <option value="client">Client</option>
                       <option value="archived">Archived</option>
                     </select>
                   </div>
                 ) : null}
              </div>
            ))}
          </div>
          {/* Optionally, show a summary of how many leads each user has */}
          {role === "admin" && (
            <div className="mt-4">
              <h4 className="text-sm font-bold mb-2" style={{ color: themeColor }}>Leads per User:</h4>
                  <ul className="text-xs text-gray-300">
                {usersToDivide.map(user => (
                  <li key={user.id}>
                    {user.label}: {leadsData.filter(l => Number(l.owner) === Number(user.id)).length}
                  </li>
                ))}
              </ul>
              {/* Final Assign Button */}
              <button
                className={`mt-6 text-white px-4 py-2 rounded shadow font-bold ${isFinalAssigned ? "opacity-60 cursor-not-allowed" : ""}`}
                style={{ background: `linear-gradient(90deg, ${themeColor} 0%, #FF5722 100%)` }}
                onClick={handleFinalAssign}
                disabled={isFinalAssigned}
              >
                Final Assign
              </button>
              {isFinalAssigned && (
                <div className="mt-2 text-green-400 font-bold">Leads have been assigned!</div>
              )}
            </div>
          )}
        </div>
      )}

          <div className="p-6 bg-gradient-to-br from-[#1A1A2E] via-[#16213E] to-[#0F3460] rounded-3xl shadow-2xl">
        {/* Pipeline Analytics */}
        <div className="mb-6 flex gap-6 items-center">
          <div className="glass-card flex flex-col items-center justify-center px-6 py-4">
            <span className="text-lg font-bold text-[#00ADB5]">Conversion Rate</span>
            <span className="text-3xl font-bold text-[#FF5722]">{conversionRate}%</span>
          </div>
          <div className="glass-card flex flex-col items-center justify-center px-6 py-4">
            <span className="text-lg font-bold text-[#00ADB5]">Clients</span>
            <span className="text-3xl font-bold text-[#00ADB5]">{clientCount}</span>
          </div>
          <button
            onClick={addStage}
            className="text-white px-4 py-2 rounded shadow font-bold"
            style={{ background: `linear-gradient(90deg, ${themeColor} 0%, #FF5722 100%)` }}
          >
            + Add Stage
          </button>
        </div>
        <DragDropContext onDragEnd={onDragEnd}>
          <div className="flex gap-6 overflow-x-auto">
            {customStages.map((status) => (
              <Droppable droppableId={status.key} key={status.key}>
                {(provided) => (
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className="flex-1 min-w-[250px] bg-[#181c2f]/70 rounded-2xl p-4 shadow-lg"
                    style={{ border: `1px solid ${themeColor}` }}
                  >
                    <div className="flex items-center gap-2 mb-4">
                      <span className={`w-3 h-3 rounded-full ${status.color} inline-block`}></span>
                      <span className="font-semibold text-[#00ADB5] text-lg drop-shadow">{status.icon} {status.label}</span>
                    </div>
                    <div className="space-y-4 min-h-[60px]">
                      {pipeline[status.key]?.map((card, idx) => {
                        const stableId = card && card.id ? String(card.id) : `${status.key}-${idx}`;
                        return (
                          <Draggable draggableId={stableId} index={idx} key={stableId}>
                            {(provided, snapshot) => (
                              <div
                                ref={provided.innerRef}
                                {...provided.draggableProps}
                                {...provided.dragHandleProps}
                                className={`rounded-xl p-4 bg-gradient-to-br from-[#16213E] via-[#0F3460] to-[#232946] shadow-md transition-all ${
                                  snapshot.isDragging ? "scale-105 shadow-2xl animate-bounce" : ""
                                }`}
                                style={{ borderLeft: `4px solid ${themeColor}` }}
                              >
                                <div className="flex justify-between items-center mb-2">
                                  <span
                                    className="font-bold cursor-pointer text-lg drop-shadow"
                                    onClick={() => openDrawer(card, status.key)}
                                    style={{ color: themeColor }}
                                  >
                                    {card.name}
                                  </span>
                                  <span title={status.label}>{status.icon}</span>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-xs text-gray-300">
                                    Owner: <span className="font-semibold text-white">{card.owner}</span>
                                  </span>
                                  <button
                                    className="text-xs hover:underline font-bold"
                                    onClick={() =>
                                      setAssignModal({ open: true, card, status: status.key })
                                    }
                                    style={{ color: '#FF5722' }}
                                  >
                                    Assign
                                  </button>
                                </div>
                              </div>
                            )}
                          </Draggable>
                        );
                      })}
                      {provided.placeholder}
                    </div>
                  </div>
                )}
              </Droppable>
            ))}
          </div>
        </DragDropContext>

        {/* Lead Details Drawer */}
        {drawer.open && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-end z-50">
            <div className="bg-[#232946] w-full max-w-md h-full p-8 shadow-2xl rounded-l-2xl flex flex-col">
              <button
                className="text-pink-400 text-lg font-bold mb-6 self-end"
                onClick={closeDrawer}
              >
                &times;
              </button>
              <h3 className="text-xl font-bold text-pink-400 mb-2">{drawer.card.name}</h3>
              <div className="mb-2 text-purple-200">Owner: {drawer.card.owner}</div>
              <div className="mb-4 text-purple-100">{drawer.card.details || "No details available."}</div>
              <div className="mt-auto">
                <button
                  className="bg-pink-500 hover:bg-pink-600 text-white px-4 py-2 rounded shadow font-bold w-full"
                  onClick={closeDrawer}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Assign User Modal */}
        {assignModal.open && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
            <div className="bg-[#232946] rounded-2xl p-8 shadow-2xl min-w-[300px]">
              <h3 className="text-lg font-bold mb-4 text-pink-400">Assign Owner</h3>
              <div className="space-y-2">
                {usersToDivide.map((user) => (
                  <button
                    key={user.id}
                    className="block w-full text-left px-4 py-2 rounded hover:bg-pink-500/30 text-purple-100"
                    onClick={() => assignOwner(user.id)}
                  >
                    {user.label}
                  </button>
                ))}
              </div>
              <button
                className="mt-6 text-xs text-gray-400 hover:text-pink-400"
                onClick={() => setAssignModal({ open: false, card: null, status: null })}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
      <style>{`
  .glass-card {
    background: rgba(36, 36, 62, 0.7);
    border-radius: 1.5rem;
    box-shadow: 0 8px 32px 0 rgba(31, 38, 135, 0.37);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid rgba(255,255,255,0.18);
    padding: 2rem;
    margin-bottom: 2rem;
    transition: box-shadow 0.3s, transform 0.3s;
  }
  .glass-card:hover {
    box-shadow: 0 12px 40px 0 rgba(255, 0, 128, 0.25), 0 8px 32px 0 rgba(31, 38, 135, 0.37);
    transform: translateY(-4px) scale(1.02);
  }
  .animate-bounce {
    animation: bounce 0.6s;
  }
  @keyframes bounce {
    0%, 100% { transform: translateY(0);}
    50% { transform: translateY(-8px);}
  }
`}</style>
    </div>
  );
}
