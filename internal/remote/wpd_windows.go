//go:build windows

package remote

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/go-ole/go-ole"
	"golang.org/x/sys/windows"
)

// This file implements the "mtp" scheme on top of the Windows Portable Devices
// (WPD) COM API. WPD is exposed only as COM, so the backend drives the raw
// vtables itself: go-ole is used to create the COM objects and to read error
// text, while method calls go through comPtr.call, which indexes the vtable.
//
// COM objects are apartment-bound. All calls for a device therefore happen on
// a single goroutine locked to one OS thread, which owns the MTA apartment for
// the lifetime of the connection. Public Backend methods marshal their work to
// that goroutine through a request channel.

// CLSIDs and IIDs from PortableDeviceApi.h / PortableDeviceTypes.h.
var (
	clsidPortableDevice                    = ole.NewGUID("728a21c5-3d9e-48d7-9810-864848f0f404")
	clsidPortableDeviceManager             = ole.NewGUID("0af10cec-2ecd-4b92-9581-34f6ae0637f3")
	clsidPortableDeviceValues              = ole.NewGUID("0c15d503-d017-47ce-9016-7b3f978721cc")
	clsidPortableDeviceKeyCollection       = ole.NewGUID("de2d022d-2480-43be-97f0-d1fa2cf98f4f")
	clsidPortableDevicePropVariantColl     = ole.NewGUID("08a99e2f-6d6d-4b80-af5a-baf2bcbe4cb9")
	iidPortableDeviceManager               = ole.NewGUID("a1567595-4c2f-4574-a6fa-ecef917b9a40")
	iidPortableDevice                      = ole.NewGUID("625e2df8-6392-4cf0-9ad1-3cfa5f17775c")
	iidPortableDeviceContent               = ole.NewGUID("6a96ed84-7c73-4480-9938-bf5af477d426")
	iidEnumPortableDeviceObjectIDs         = ole.NewGUID("10ece955-cf41-4728-bfa0-41eedf1bbf19")
	iidPortableDeviceProperties            = ole.NewGUID("7f6d695c-03df-4439-a809-59266beee3a6")
	iidPortableDeviceResources             = ole.NewGUID("fd8878ac-d841-4d17-891c-e6829cdb6934")
	iidPortableDeviceValues                = ole.NewGUID("6848f6f2-3155-4f86-b6f5-263eeeab3143")
	iidPortableDeviceKeyCollection         = ole.NewGUID("dada2357-e0ad-492e-98db-dd61c53ba353")
	iidPortableDevicePropVariantCollection = ole.NewGUID("89b2e422-4f1b-4316-bcef-a44afea83eb3")
)

// WPD property-key sets. Keys are grouped by their format GUID: object keys
// (EF6B490D...) describe file/folder objects, resource keys identify a
// transfer stream, and client keys configure the Open handshake.
const (
	wpdObjectFmtID = "ef6b490d-5cd8-437a-affc-da8b60ee4a3c"
	wpdClientFmtID = "204d9f0c-2292-4080-9f42-40664e70f859"
)

var (
	kObjectParentID       = newKey(wpdObjectFmtID, 3)
	kObjectName           = newKey(wpdObjectFmtID, 4)
	kObjectFormat         = newKey(wpdObjectFmtID, 6)
	kObjectContentType    = newKey(wpdObjectFmtID, 7)
	kObjectSize           = newKey(wpdObjectFmtID, 11)
	kObjectOriginalName   = newKey(wpdObjectFmtID, 12)
	kObjectDateModified   = newKey(wpdObjectFmtID, 19)
	kResourceDefault      = newKey("e81e79be-34f0-41bf-b53f-f1a06ae87842", 0)
	kClientName           = newKey(wpdClientFmtID, 2)
	kClientMajor          = newKey(wpdClientFmtID, 3)
	kClientMinor          = newKey(wpdClientFmtID, 4)
	kClientRevision       = newKey(wpdClientFmtID, 5)
	kClientSQOS           = newKey(wpdClientFmtID, 8)
	contentTypeFolder     = *ole.NewGUID("27e2e392-a111-48e0-ab0c-e17705a05f85")
	contentTypeFunctional = *ole.NewGUID("99ed0160-17ff-4c44-9d98-1d7a6f941921")
	formatPropertiesOnly  = *ole.NewGUID("30010000-ae6c-4804-98ba-c57b46965fe7")
	formatUnspecified     = *ole.NewGUID("30000000-ae6c-4804-98ba-c57b46965fe7")
)

const (
	// deviceObjectID is the well-known root object of a WPD device.
	deviceObjectID = "DEVICE"

	// vtLPWSTR is the PROPVARIANT type of an object-id string.
	vtLPWSTR = 16 + 15
	// vtDate is the PROPVARIANT type of WPD_OBJECT_DATE_MODIFIED.
	vtDate = 7
)

// propertyKey mirrors the WPD PROPERTYKEY layout (a GUID followed by a DWORD).
type propertyKey struct {
	fmtid ole.GUID
	pid   uint32
}

func newKey(guid string, pid uint32) propertyKey {
	return propertyKey{fmtid: *ole.NewGUID(guid), pid: pid}
}

// propVariant mirrors the 24-byte x64 PROPVARIANT. Only the timestamp and
// string payloads are read by this backend.
type propVariant struct {
	vt         uint16
	wReserved1 uint16
	wReserved2 uint16
	wReserved3 uint16
	val        uintptr
	_          uintptr
}

// Vtable method indices (after the three IUnknown slots).
const (
	ipdmGetDevices            = 3
	ipdmGetDeviceFriendlyName = 5

	ipdOpen    = 3
	ipdContent = 5

	ipdcEnumObjects                       = 3
	ipdcProperties                        = 4
	ipdcTransfer                          = 5
	ipdcCreateObjectWithPropertiesOnly    = 6
	ipdcCreateObjectWithPropertiesAndData = 7
	ipdcDelete                            = 8
	ipdcMove                              = 11

	ienumNext = 3

	ippGetValues = 5
	ippSetValues = 6

	iprGetStream = 5

	istreamRead   = 3
	istreamWrite  = 4
	istreamCommit = 8

	ipvGetValue                     = 6
	ipvSetStringValue               = 7
	ipvGetStringValue               = 8
	ipvSetUnsignedIntegerValue      = 9
	ipvSetUnsignedLargeIntegerValue = 13
	ipvGetUnsignedLargeIntegerValue = 14
	ipvSetGuidValue                 = 27
	ipvGetGuidValue                 = 28

	ipkAdd = 5

	ipvcAdd = 5
)

// comPtr is a raw COM interface pointer.
type comPtr uintptr

func (p comPtr) vtbl() uintptr {
	return *(*uintptr)(unsafe.Pointer(uintptr(p)))
}

// call invokes vtable method idx with the given arguments (This is prepended)
// and returns the HRESULT.
func (p comPtr) call(idx int, args ...uintptr) int32 {
	fn := *(*uintptr)(unsafe.Pointer(p.vtbl() + uintptr(idx)*unsafe.Sizeof(uintptr(0))))
	all := make([]uintptr, 0, len(args)+1)
	all = append(all, uintptr(p))
	all = append(all, args...)
	r, _, _ := syscall.SyscallN(fn, all...)
	return int32(r)
}

func (p comPtr) release() {
	if p != 0 {
		p.call(2) // IUnknown::Release
	}
}

func hrErr(op string, hr int32) error {
	return fmt.Errorf("mtp: %s: %w", op, ole.NewError(uintptr(uint32(hr))))
}

func utf16p(s string) *uint16 {
	p, _ := windows.UTF16PtrFromString(s)
	return p
}

func pu(p *uint16) uintptr { return uintptr(unsafe.Pointer(p)) }

// initCOM joins the current thread to the process MTA. It reports whether the
// caller must call ole.CoUninitialize afterwards.
func initCOM() bool {
	err := ole.CoInitializeEx(0, ole.COINIT_MULTITHREADED)
	if err == nil {
		return true
	}
	if oe, ok := err.(*ole.OleError); ok && oe.Code() == 1 {
		// S_FALSE: already initialized on this thread; still balanced.
		return true
	}
	// Another error (e.g. RPC_E_CHANGED_MODE) means the thread is already in an
	// apartment we do not own; use it but do not uninitialize it.
	return false
}

// MTPDevices lists connected MTP devices through the WPD device manager.
func MTPDevices() []MTPDevice {
	ch := make(chan []MTPDevice, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if initCOM() {
			defer ole.CoUninitialize()
		}
		ch <- enumerateDevices()
	}()
	return <-ch
}

func enumerateDevices() []MTPDevice {
	unk, err := ole.CreateInstance(clsidPortableDeviceManager, iidPortableDeviceManager)
	if err != nil {
		return nil
	}
	mgr := comPtr(uintptr(unsafe.Pointer(unk)))
	defer mgr.release()

	var count uint32
	if hr := mgr.call(ipdmGetDevices, 0, uintptr(unsafe.Pointer(&count))); hr < 0 || count == 0 {
		return nil
	}
	ids := make([]uintptr, count)
	if hr := mgr.call(ipdmGetDevices, uintptr(unsafe.Pointer(&ids[0])), uintptr(unsafe.Pointer(&count))); hr < 0 {
		return nil
	}
	out := make([]MTPDevice, 0, count)
	for i := 0; i < int(count); i++ {
		pnp := windows.UTF16PtrToString((*uint16)(unsafe.Pointer(ids[i])))
		ole.CoTaskMemFree(ids[i])
		if pnp == "" {
			continue
		}
		name := deviceFriendlyName(mgr, pnp)
		if name == "" {
			name = pnp
		}
		out = append(out, MTPDevice{Path: "mtp://" + encodeDeviceID(pnp) + "/", Name: name})
	}
	return out
}

func deviceFriendlyName(mgr comPtr, pnp string) string {
	p := utf16p(pnp)
	defer runtime.KeepAlive(p)
	n := uint32(256)
	buf := make([]uint16, n)
	hr := mgr.call(ipdmGetDeviceFriendlyName, pu(p), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	if hr < 0 && n > 0 {
		buf = make([]uint16, n)
		hr = mgr.call(ipdmGetDeviceFriendlyName, pu(p), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	}
	if hr < 0 {
		return ""
	}
	return windows.UTF16ToString(buf)
}

func encodeDeviceID(pnp string) string { return hex.EncodeToString([]byte(pnp)) }

func decodeDeviceID(s string) (string, error) {
	b, err := hex.DecodeString(s)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// mtpBackend is one open device. Requests are executed on the dedicated COM
// goroutine started by mtpConnect.
type mtpBackend struct {
	req  chan func()
	quit chan struct{}
	done chan struct{}
	once sync.Once

	device  comPtr
	content comPtr
	props   comPtr
	res     comPtr
}

var errMTPClosed = errors.New("mtp: connection closed")

func mtpConnect(ctx context.Context, loc Location) (Backend, error) {
	pnp, err := decodeDeviceID(loc.Host)
	if err != nil {
		return nil, fmt.Errorf("mtp: invalid device id: %w", err)
	}
	b := &mtpBackend{
		req:  make(chan func(), 1),
		quit: make(chan struct{}),
		done: make(chan struct{}),
	}
	ready := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if initCOM() {
			defer ole.CoUninitialize()
		}
		if err := b.open(pnp); err != nil {
			b.releaseAll()
			ready <- err
			return
		}
		ready <- nil
		defer close(b.done)
		for {
			select {
			case fn := <-b.req:
				fn()
			case <-b.quit:
				b.releaseAll()
				return
			}
		}
	}()

	select {
	case err := <-ready:
		if err != nil {
			return nil, err
		}
		return b, nil
	case <-ctx.Done():
		close(b.quit)
		return nil, ctx.Err()
	}
}

// do runs fn on the COM goroutine and waits for it to finish.
func (b *mtpBackend) do(fn func()) error {
	exec := make(chan struct{})
	select {
	case b.req <- func() {
		fn()
		close(exec)
	}:
	case <-b.quit:
		return errMTPClosed
	}
	select {
	case <-exec:
		return nil
	case <-b.quit:
		return errMTPClosed
	}
}

func (b *mtpBackend) open(pnp string) error {
	unk, err := ole.CreateInstance(clsidPortableDevice, iidPortableDevice)
	if err != nil {
		return fmt.Errorf("mtp: open device: %w", err)
	}
	b.device = comPtr(uintptr(unsafe.Pointer(unk)))

	if p, perr := windows.UTF16PtrFromString(pnp); perr == nil {
		client := newClientInfo()
		hr := b.device.call(ipdOpen, uintptr(unsafe.Pointer(p)), uintptr(client))
		runtime.KeepAlive(p)
		client.release()
		if hr < 0 {
			return hrErr("Open", hr)
		}
	} else {
		return fmt.Errorf("mtp: bad device id: %w", perr)
	}
	var content uintptr
	if hr := b.device.call(ipdContent, uintptr(unsafe.Pointer(&content))); hr < 0 {
		return hrErr("Content", hr)
	}
	b.content = comPtr(content)

	var props uintptr
	if hr := b.content.call(ipdcProperties, uintptr(unsafe.Pointer(&props))); hr < 0 {
		return hrErr("Properties", hr)
	}
	b.props = comPtr(props)

	var res uintptr
	if hr := b.content.call(ipdcTransfer, uintptr(unsafe.Pointer(&res))); hr < 0 {
		return hrErr("Transfer", hr)
	}
	b.res = comPtr(res)
	return nil
}

func (b *mtpBackend) releaseAll() {
	b.res.release()
	b.props.release()
	b.content.release()
	b.device.release()
	b.res, b.props, b.content, b.device = 0, 0, 0, 0
}

func (b *mtpBackend) Close() error {
	b.once.Do(func() { close(b.quit) })
	<-b.done
	return nil
}

// wpdObject is the metadata cached for one device object.
type wpdObject struct {
	id     string
	parent string
	name   string
	isDir  bool
	size   int64
	mod    time.Time
}

func (o wpdObject) toInfo() Info {
	mode := os.FileMode(0o644)
	if o.isDir {
		mode = os.ModeDir | 0o755
	}
	return Info{name: o.name, size: o.size, mode: mode, modTime: o.mod}
}

func (b *mtpBackend) List(rel string) ([]Info, error) {
	var out []Info
	var err error
	if e := b.do(func() { out, err = b.list(rel) }); e != nil {
		return nil, e
	}
	return out, err
}

func (b *mtpBackend) list(rel string) ([]Info, error) {
	parentID := deviceObjectID
	rel = strings.Trim(rel, "/")
	if rel != "" {
		o, err := b.resolve(rel)
		if err != nil {
			return nil, err
		}
		if !o.isDir {
			return nil, fmt.Errorf("mtp: %s: not a directory", rel)
		}
		parentID = o.id
	}
	ids, err := b.enumerate(parentID)
	if err != nil {
		return nil, err
	}
	out := make([]Info, 0, len(ids))
	for _, id := range ids {
		out = append(out, b.readObject(id).toInfo())
	}
	return out, nil
}

func (b *mtpBackend) Stat(rel string) (Info, error) {
	var info Info
	var err error
	if e := b.do(func() {
		rel = strings.Trim(rel, "/")
		if rel == "" {
			info = Info{name: "", mode: os.ModeDir | 0o755, modTime: time.Now()}
			return
		}
		o, rerr := b.resolve(rel)
		if rerr != nil {
			err = rerr
			return
		}
		info = o.toInfo()
	}); e != nil {
		return Info{}, e
	}
	return info, err
}

func (b *mtpBackend) Open(rel string) (io.ReadCloser, error) {
	var stream comPtr
	var err error
	if e := b.do(func() {
		o, rerr := b.resolve(strings.Trim(rel, "/"))
		if rerr != nil {
			err = rerr
			return
		}
		if o.isDir {
			err = fmt.Errorf("mtp: %s: is a directory", rel)
			return
		}
		stream, err = b.getStream(o.id)
	}); e != nil {
		return nil, e
	}
	if err != nil {
		return nil, err
	}
	return &mtpReader{b: b, stream: stream}, nil
}

func (b *mtpBackend) Create(rel string, size int64) (io.WriteCloser, error) {
	parentRel, name := parentAndName(rel)
	var parentID string
	var err error
	if e := b.do(func() {
		o, rerr := b.resolve(parentRel)
		if rerr != nil {
			err = rerr
			return
		}
		parentID = o.id
	}); e != nil {
		return nil, e
	}
	if err != nil {
		return nil, err
	}
	if name == "" {
		return nil, errors.New("mtp: empty file name")
	}
	if size < 0 {
		f, ferr := os.CreateTemp("", "go-commander-mtp-*")
		if ferr != nil {
			return nil, ferr
		}
		return &mtpBufferedWriter{b: b, parentID: parentID, name: name, f: f}, nil
	}
	var stream comPtr
	if e := b.do(func() { stream, err = b.createStream(parentID, name, size) }); e != nil {
		return nil, e
	}
	if err != nil {
		return nil, err
	}
	return &mtpWriter{b: b, stream: stream}, nil
}

func (b *mtpBackend) MkdirAll(rel string) error {
	rel = strings.Trim(rel, "/")
	if rel == "" {
		return nil
	}
	var err error
	if e := b.do(func() {
		parentID := deviceObjectID
		for _, seg := range strings.Split(rel, "/") {
			if seg == "" {
				continue
			}
			ids, e := b.enumerate(parentID)
			if e != nil {
				err = e
				return
			}
			next := ""
			for _, id := range ids {
				if o := b.readObject(id); o.isDir && o.name == seg {
					next = id
					break
				}
			}
			if next == "" {
				id, cerr := b.createFolder(parentID, seg)
				if cerr != nil {
					err = cerr
					return
				}
				next = id
			}
			parentID = next
		}
	}); e != nil {
		return e
	}
	return err
}

func (b *mtpBackend) Remove(rel string) error {
	var err error
	if e := b.do(func() {
		o, rerr := b.resolve(strings.Trim(rel, "/"))
		if rerr != nil {
			err = rerr
			return
		}
		err = b.deleteObject(o.id)
	}); e != nil {
		return e
	}
	return err
}

func (b *mtpBackend) Rename(oldRel, newRel string) error {
	var err error
	if e := b.do(func() { err = b.rename(oldRel, newRel) }); e != nil {
		return e
	}
	return err
}

func (b *mtpBackend) rename(oldRel, newRel string) error {
	o, err := b.resolve(strings.Trim(oldRel, "/"))
	if err != nil {
		return err
	}
	newParentRel, newName := parentAndName(newRel)
	if newName == "" {
		return errors.New("mtp: empty file name")
	}
	parent, err := b.resolve(newParentRel)
	if err != nil {
		return err
	}
	if o.parent != parent.id {
		if err := b.moveObject(o.id, parent.id); err != nil {
			return err
		}
	}
	if o.name == newName {
		return nil
	}
	key := kObjectName
	if !o.isDir {
		key = kObjectOriginalName
	}
	return b.setObjectString(o.id, key, newName)
}

// --- object lookup helpers (run on the COM goroutine) ---

func (b *mtpBackend) enumerate(parentID string) ([]string, error) {
	var enum uintptr
	pp := utf16p(parentID)
	defer runtime.KeepAlive(pp)
	if hr := b.content.call(ipdcEnumObjects, 0, pu(pp), 0, uintptr(unsafe.Pointer(&enum))); hr < 0 {
		return nil, hrErr("EnumObjects", hr)
	}
	e := comPtr(enum)
	defer e.release()

	const batch = 64
	ids := make([]uintptr, batch)
	var out []string
	for {
		var fetched uint32
		if hr := e.call(ienumNext, batch, uintptr(unsafe.Pointer(&ids[0])), uintptr(unsafe.Pointer(&fetched))); hr < 0 {
			return nil, hrErr("Next", hr)
		}
		for i := 0; i < int(fetched); i++ {
			out = append(out, windows.UTF16PtrToString((*uint16)(unsafe.Pointer(ids[i]))))
			ole.CoTaskMemFree(ids[i])
		}
		if fetched < batch {
			break
		}
	}
	return out, nil
}

func (b *mtpBackend) resolve(rel string) (wpdObject, error) {
	rel = strings.Trim(rel, "/")
	cur := wpdObject{id: deviceObjectID, isDir: true}
	if rel == "" {
		return cur, nil
	}
	for _, seg := range strings.Split(rel, "/") {
		if seg == "" {
			continue
		}
		ids, err := b.enumerate(cur.id)
		if err != nil {
			return wpdObject{}, err
		}
		found := false
		for _, id := range ids {
			o := b.readObject(id)
			if o.name == seg {
				cur = o
				found = true
				break
			}
		}
		if !found {
			return wpdObject{}, fmt.Errorf("mtp: %s: %w", rel, os.ErrNotExist)
		}
	}
	return cur, nil
}

func (b *mtpBackend) readObject(id string) wpdObject {
	o := wpdObject{id: id}
	keys := b.keyCollection(kObjectName, kObjectOriginalName, kObjectContentType, kObjectSize, kObjectDateModified, kObjectParentID)
	defer keys.release()
	if keys == 0 {
		return o
	}
	var vals uintptr
	pp := utf16p(id)
	defer runtime.KeepAlive(pp)
	if hr := b.props.call(ippGetValues, pu(pp), uintptr(keys), uintptr(unsafe.Pointer(&vals))); hr < 0 {
		o.name = id
		return o
	}
	v := comPtr(vals)
	defer v.release()

	name := v.str(kObjectName)
	orig := v.str(kObjectOriginalName)
	ct, _ := v.guid(kObjectContentType)
	o.parent = v.str(kObjectParentID)
	o.size = int64(v.uLarge(kObjectSize))
	o.mod = v.date(kObjectDateModified)
	o.isDir = guidEqual(ct, contentTypeFolder) || guidEqual(ct, contentTypeFunctional)
	if !o.isDir && orig != "" {
		name = orig
	}
	if name == "" {
		name = id
	}
	o.name = name
	return o
}

// --- property helpers ---

func (b *mtpBackend) keyCollection(keys ...propertyKey) comPtr {
	unk, err := ole.CreateInstance(clsidPortableDeviceKeyCollection, iidPortableDeviceKeyCollection)
	if err != nil {
		return 0
	}
	c := comPtr(uintptr(unsafe.Pointer(unk)))
	for i := range keys {
		c.call(ipkAdd, uintptr(unsafe.Pointer(&keys[i])))
	}
	return c
}

func newValues() comPtr {
	unk, err := ole.CreateInstance(clsidPortableDeviceValues, iidPortableDeviceValues)
	if err != nil {
		return 0
	}
	return comPtr(uintptr(unsafe.Pointer(unk)))
}

// newClientInfo builds the client-information object required by Open. Some
// drivers reject a NULL client-info pointer with E_POINTER.
func newClientInfo() comPtr {
	v := newValues()
	if v == 0 {
		return 0
	}
	p, _ := windows.UTF16PtrFromString("Go Commander")
	v.call(ipvSetStringValue, uintptr(unsafe.Pointer(&kClientName)), uintptr(unsafe.Pointer(p)))
	runtime.KeepAlive(p)
	v.call(ipvSetUnsignedIntegerValue, uintptr(unsafe.Pointer(&kClientMajor)), 1)
	v.call(ipvSetUnsignedIntegerValue, uintptr(unsafe.Pointer(&kClientMinor)), 0)
	v.call(ipvSetUnsignedIntegerValue, uintptr(unsafe.Pointer(&kClientRevision)), 0)
	v.call(ipvSetUnsignedIntegerValue, uintptr(unsafe.Pointer(&kClientSQOS)), 2) // SECURITY_IMPERSONATION
	return v
}

func (v comPtr) str(k propertyKey) string {
	var out uintptr
	if hr := v.call(ipvGetStringValue, uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&out))); hr < 0 || out == 0 {
		return ""
	}
	s := windows.UTF16PtrToString((*uint16)(unsafe.Pointer(out)))
	ole.CoTaskMemFree(out)
	return s
}

func (v comPtr) guid(k propertyKey) (ole.GUID, bool) {
	var g ole.GUID
	hr := v.call(ipvGetGuidValue, uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&g)))
	return g, hr >= 0
}

func (v comPtr) uLarge(k propertyKey) uint64 {
	var n uint64
	if hr := v.call(ipvGetUnsignedLargeIntegerValue, uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&n))); hr < 0 {
		return 0
	}
	return n
}

func (v comPtr) date(k propertyKey) time.Time {
	var pv propVariant
	if hr := v.call(ipvGetValue, uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&pv))); hr < 0 || pv.vt != vtDate {
		return time.Time{}
	}
	d := *(*float64)(unsafe.Pointer(&pv.val))
	if d <= 0 {
		return time.Time{}
	}
	// OLE automation dates count days since 1899-12-30.
	base := time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
	return base.Add(time.Duration(d * float64(24*time.Hour)))
}

func (v comPtr) setString(k propertyKey, s string) {
	if s == "" {
		return
	}
	pp := utf16p(s)
	defer runtime.KeepAlive(pp)
	v.call(ipvSetStringValue, uintptr(unsafe.Pointer(&k)), pu(pp))
}

func (v comPtr) setULarge(k propertyKey, n uint64) {
	v.call(ipvSetUnsignedLargeIntegerValue, uintptr(unsafe.Pointer(&k)), uintptr(n))
}

func (v comPtr) setGUID(k propertyKey, g ole.GUID) {
	v.call(ipvSetGuidValue, uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&g)))
}

func guidEqual(a, b ole.GUID) bool {
	return a.Data1 == b.Data1 && a.Data2 == b.Data2 && a.Data3 == b.Data3 && a.Data4 == b.Data4
}

func parentAndName(rel string) (parent, name string) {
	rel = strings.Trim(rel, "/")
	if i := strings.LastIndexByte(rel, '/'); i >= 0 {
		return rel[:i], rel[i+1:]
	}
	return "", rel
}

// --- object mutation helpers (run on the COM goroutine) ---

func (b *mtpBackend) createStream(parentID, name string, size int64) (comPtr, error) {
	vals := newValues()
	if vals == 0 {
		return 0, errors.New("mtp: cannot create property values")
	}
	defer vals.release()
	vals.setString(kObjectParentID, parentID)
	vals.setString(kObjectName, name)
	vals.setString(kObjectOriginalName, name)
	vals.setULarge(kObjectSize, uint64(size))
	vals.setGUID(kObjectFormat, formatUnspecified)

	var stream uintptr
	var optimal uint32
	if hr := b.content.call(ipdcCreateObjectWithPropertiesAndData, uintptr(vals), uintptr(unsafe.Pointer(&stream)), uintptr(unsafe.Pointer(&optimal)), 0); hr < 0 {
		return 0, hrErr("CreateObjectWithPropertiesAndData", hr)
	}
	return comPtr(stream), nil
}

func (b *mtpBackend) createFolder(parentID, name string) (string, error) {
	vals := newValues()
	if vals == 0 {
		return "", errors.New("mtp: cannot create property values")
	}
	defer vals.release()
	vals.setString(kObjectParentID, parentID)
	vals.setString(kObjectName, name)
	vals.setGUID(kObjectContentType, contentTypeFolder)
	vals.setGUID(kObjectFormat, formatPropertiesOnly)

	var out uintptr
	if hr := b.content.call(ipdcCreateObjectWithPropertiesOnly, uintptr(vals), uintptr(unsafe.Pointer(&out))); hr < 0 {
		return "", hrErr("CreateObjectWithPropertiesOnly", hr)
	}
	id := ""
	if out != 0 {
		id = windows.UTF16PtrToString((*uint16)(unsafe.Pointer(out)))
		ole.CoTaskMemFree(out)
	}
	if id == "" {
		return "", errors.New("mtp: device returned no object id for new folder")
	}
	return id, nil
}

func (b *mtpBackend) deleteObject(id string) error {
	pvc, err := newStringCollection(id)
	if err != nil {
		return err
	}
	defer pvc.release()
	var results uintptr
	if hr := b.content.call(ipdcDelete, 0, uintptr(pvc), uintptr(unsafe.Pointer(&results))); hr < 0 {
		return hrErr("Delete", hr)
	}
	if results != 0 {
		comPtr(results).release()
	}
	return nil
}

func (b *mtpBackend) moveObject(id, destID string) error {
	pvc, err := newStringCollection(id)
	if err != nil {
		return err
	}
	defer pvc.release()
	var results uintptr
	pp := utf16p(destID)
	defer runtime.KeepAlive(pp)
	if hr := b.content.call(ipdcMove, uintptr(pvc), pu(pp), uintptr(unsafe.Pointer(&results))); hr < 0 {
		return hrErr("Move", hr)
	}
	if results != 0 {
		comPtr(results).release()
	}
	return nil
}

func (b *mtpBackend) setObjectString(id string, k propertyKey, s string) error {
	vals := newValues()
	if vals == 0 {
		return errors.New("mtp: cannot create property values")
	}
	defer vals.release()
	vals.setString(k, s)
	var results uintptr
	pp := utf16p(id)
	defer runtime.KeepAlive(pp)
	if hr := b.props.call(ippSetValues, pu(pp), uintptr(vals), uintptr(unsafe.Pointer(&results))); hr < 0 {
		return hrErr("SetValues", hr)
	}
	if results != 0 {
		comPtr(results).release()
	}
	return nil
}

func newStringCollection(s string) (comPtr, error) {
	unk, err := ole.CreateInstance(clsidPortableDevicePropVariantColl, iidPortableDevicePropVariantCollection)
	if err != nil {
		return 0, err
	}
	c := comPtr(uintptr(unsafe.Pointer(unk)))
	pp := utf16p(s)
	defer runtime.KeepAlive(pp)
	pv := propVariant{vt: vtLPWSTR, val: pu(pp)}
	if hr := c.call(ipvcAdd, uintptr(unsafe.Pointer(&pv))); hr < 0 {
		c.release()
		return 0, hrErr("PropVariantCollection.Add", hr)
	}
	return c, nil
}

func (b *mtpBackend) getStream(id string) (comPtr, error) {
	var optimal uint32
	var stream uintptr
	pp := utf16p(id)
	defer runtime.KeepAlive(pp)
	if hr := b.res.call(iprGetStream, pu(pp), uintptr(unsafe.Pointer(&kResourceDefault)), 0, uintptr(unsafe.Pointer(&optimal)), uintptr(unsafe.Pointer(&stream))); hr < 0 {
		return 0, hrErr("GetStream", hr)
	}
	return comPtr(stream), nil
}

func (b *mtpBackend) streamRead(stream comPtr, p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	var n uint32
	if hr := stream.call(istreamRead, uintptr(unsafe.Pointer(&p[0])), uintptr(len(p)), uintptr(unsafe.Pointer(&n))); hr < 0 {
		return 0, hrErr("Read", hr)
	}
	return int(n), nil
}

func (b *mtpBackend) streamWrite(stream comPtr, p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	var n uint32
	if hr := stream.call(istreamWrite, uintptr(unsafe.Pointer(&p[0])), uintptr(len(p)), uintptr(unsafe.Pointer(&n))); hr < 0 {
		return 0, hrErr("Write", hr)
	}
	return int(n), nil
}

func (b *mtpBackend) streamCommit(stream comPtr) error {
	hr := stream.call(istreamCommit, 0)
	stream.release()
	if hr < 0 {
		return hrErr("Commit", hr)
	}
	return nil
}

// transferFromFile creates an object and streams f into it. It runs entirely
// on the COM goroutine.
func (b *mtpBackend) transferFromFile(parentID, name string, f *os.File, size int64) error {
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	stream, err := b.createStream(parentID, name, size)
	if err != nil {
		return err
	}
	buf := make([]byte, 256*1024)
	for {
		n, rerr := f.Read(buf)
		if n > 0 {
			p := buf[:n]
			for len(p) > 0 {
				wrote, werr := b.streamWrite(stream, p)
				if werr != nil {
					stream.release()
					return werr
				}
				p = p[wrote:]
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			stream.release()
			return rerr
		}
	}
	return b.streamCommit(stream)
}

// --- stream adapters ---

type mtpReader struct {
	b      *mtpBackend
	stream comPtr
	done   bool
}

func (r *mtpReader) Read(p []byte) (int, error) {
	if r.done {
		return 0, io.EOF
	}
	var n int
	var err error
	if e := r.b.do(func() { n, err = r.b.streamRead(r.stream, p) }); e != nil {
		return 0, e
	}
	if err != nil {
		return 0, err
	}
	if n == 0 {
		r.done = true
		return 0, io.EOF
	}
	return n, nil
}

func (r *mtpReader) Close() error {
	if r.stream != 0 {
		s := r.stream
		r.stream = 0
		_ = r.b.do(func() { s.release() })
	}
	r.done = true
	return nil
}

type mtpWriter struct {
	b      *mtpBackend
	stream comPtr
	closed bool
}

func (w *mtpWriter) Write(p []byte) (int, error) {
	if w.closed {
		return 0, os.ErrClosed
	}
	total := 0
	for len(p) > 0 {
		var n int
		var err error
		if e := w.b.do(func() { n, err = w.b.streamWrite(w.stream, p) }); e != nil {
			return total, e
		}
		if err != nil {
			return total, err
		}
		if n == 0 {
			return total, io.ErrShortWrite
		}
		total += n
		p = p[n:]
	}
	return total, nil
}

func (w *mtpWriter) Close() error {
	if w.closed {
		return nil
	}
	w.closed = true
	s := w.stream
	w.stream = 0
	if s == 0 {
		return nil
	}
	var err error
	if e := w.b.do(func() { err = w.b.streamCommit(s) }); e != nil {
		return e
	}
	return err
}

// mtpBufferedWriter handles destinations whose final size is unknown: it
// buffers to a temporary file and creates the device object only on Close.
type mtpBufferedWriter struct {
	b        *mtpBackend
	parentID string
	name     string
	f        *os.File
	closed   bool
}

func (w *mtpBufferedWriter) Write(p []byte) (int, error) {
	if w.closed {
		return 0, os.ErrClosed
	}
	return w.f.Write(p)
}

func (w *mtpBufferedWriter) Close() error {
	if w.closed {
		return nil
	}
	w.closed = true
	defer os.Remove(w.f.Name())
	defer w.f.Close()

	st, err := w.f.Stat()
	if err != nil {
		return err
	}
	var terr error
	if e := w.b.do(func() { terr = w.b.transferFromFile(w.parentID, w.name, w.f, st.Size()) }); e != nil {
		return e
	}
	return terr
}
